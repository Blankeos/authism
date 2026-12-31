//! What someone who is signed in can see and change.

use axum::{
    Json,
    extract::{Path, rejection::PathRejection},
    http::header::CACHE_CONTROL,
    response::IntoResponse,
};
use serde::Deserialize;
use serde_json::json;

use super::{
    Answer,
    db::{self, User, now},
    limits,
    links::{self, Purpose},
    mail::News,
    ok,
    provider_list::PROVIDERS,
    providers,
    refusal::Refusal,
    sessions::{self, Fresh, SignedIn, session_json, user_json},
    visit::{Cookie, Fields, Text, Visit},
    words,
};

pub async fn methods(visit: Visit) -> Answer {
    let auth = visit.auth();
    let mut methods = json!({ "confirm_email": auth.settings.confirm_email, "mail": auth.mailer.is_some() });
    for provider in PROVIDERS {
        methods[provider.name] = auth.settings.client(provider.name).is_some().into();
    }
    Ok(Json(methods))
}

pub async fn session(visit: Visit) -> Answer {
    let Some(SignedIn { user, session }) = sessions::find(&visit).await? else {
        return Ok(Json(json!({ "user": null, "session": null })));
    };
    let mut db = visit.auth().db.pool().acquire().await?;
    Ok(Json(json!({ "user": user_json(&mut db, &user).await?, "session": session_json(&session, &session.id) })))
}

pub async fn sign_out(visit: Visit) -> Answer {
    let mut db = visit.auth().db.pool().acquire().await?;
    sessions::end_this(&mut db, &visit).await?;
    visit.clear_cookie(Cookie::Session);
    Ok(ok())
}

pub async fn sessions(person: SignedIn, visit: Visit) -> Answer {
    let live = sessions::live(&visit, &person.user.id).await?;
    let list: Vec<_> = live.iter().map(|one| session_json(one, &person.session.id)).collect();
    Ok(Json(json!({ "sessions": list })))
}

pub async fn end_session(person: SignedIn, visit: Visit, id: Result<Path<String>, PathRejection>) -> Answer {
    // A path that isn't text names nothing, and PostgreSQL can't even look for a NUL.
    let id = id.ok().map(|Path(id)| id).filter(|id| !id.contains('\0')).ok_or(Refusal::NotFound)?;
    let (mut tx, user) = sessions::begin_change(&visit, &person).await?;
    if !sessions::end_one(&mut tx, &user.id, &id).await? {
        return Err(Refusal::NotFound);
    }
    tx.commit().await?;
    if id == person.session.id {
        visit.clear_cookie(Cookie::Session);
    }
    Ok(ok())
}

pub async fn end_all_sessions(person: SignedIn, visit: Visit) -> Answer {
    let (mut tx, user) = sessions::begin_change(&visit, &person).await?;
    sessions::end_all(&mut tx, &user.id).await?;
    tx.commit().await?;
    visit.clear_cookie(Cookie::Session);
    Ok(ok())
}

#[derive(Deserialize)]
pub struct NewPassword {
    password: Text,
}

pub async fn change_password(Fields(typed): Fields<NewPassword>, Fresh(person): Fresh, visit: Visit) -> Answer {
    let auth = visit.auth();
    // A session from before confirmation was turned on must not get a new one this way.
    if auth.settings.confirm_email && person.user.email_confirmed_at.is_none() {
        auth.mail_confirm(&visit.address(), person.user).await;
        return Err(Refusal::ConfirmEmail);
    }
    words::check_password(&typed.password.0, &person.user.email)?;
    let hash = auth.passwords.hash(&typed.password.0).await?;

    let (mut tx, user) = sessions::begin_change(&visit, &person).await?;
    sqlx::query("UPDATE auth_user SET password_hash = $1 WHERE id = $2")
        .bind(&hash)
        .bind(&user.id)
        .execute(&mut *tx)
        .await?;
    let user = User { password_hash: Some(hash), ..user };
    sessions::end_all(&mut tx, &user.id).await?;
    links::delete_but_owners(&mut tx, &user).await?;
    let answer = sessions::sign_in(tx, &visit, &user).await?;
    auth.notify(&user, News::PasswordChanged);
    Ok(answer)
}

#[derive(Deserialize)]
pub struct NewEmail {
    email: Text,
}

pub async fn change_email(Fields(typed): Fields<NewEmail>, Fresh(person): Fresh, visit: Visit) -> Answer {
    let auth = visit.auth();
    if auth.mailer.is_none() {
        return Err(Refusal::MethodOff);
    }
    let email = words::email(&typed.email.0).ok_or(Refusal::InvalidEmail)?;
    limits::count_mail(auth.db.pool(), &visit.address(), Purpose::ChangeEmail, &email).await?;
    auth.mail_change_email(email, person.user.id);
    Ok(ok())
}

#[derive(Deserialize)]
pub struct Token {
    token: Text,
}

/// Only for the account that asked: when the address was mistyped, a stranger holds the link.
pub async fn finish_change_email(Fields(typed): Fields<Token>, person: SignedIn, visit: Visit) -> Answer {
    let auth = visit.auth();
    let token = &typed.token.0;
    let link = links::look_for(auth.db.pool(), token, Purpose::ChangeEmail).await?;
    if link.user_id.as_ref() != Some(&person.user.id) {
        return Err(Refusal::InvalidToken);
    }

    let (mut tx, before) = sessions::begin_change(&visit, &person).await?;
    links::use_up(&mut tx, token, Purpose::ChangeEmail).await?;
    let user: User =
        sqlx::query_as("UPDATE auth_user SET email = $1, email_confirmed_at = $2 WHERE id = $3 RETURNING *")
            .bind(&link.email)
            .bind(now())
            .bind(&before.id)
            .fetch_one(&mut *tx)
            .await
            .map_err(db::or_taken(Refusal::EmailTaken))?;
    sessions::end_all(&mut tx, &user.id).await?;
    links::delete_all(&mut tx, &user.id).await?;
    let answer = sessions::sign_in(tx, &visit, &user).await?;
    auth.notify(&before, News::EmailChanged);
    Ok(answer)
}

pub async fn delete_user(Fresh(person): Fresh, visit: Visit) -> Answer {
    let (mut tx, user) = sessions::begin_change(&visit, &person).await?;
    // Everything else goes with it: ON DELETE CASCADE.
    sqlx::query("DELETE FROM auth_user WHERE id = $1").bind(&user.id).execute(&mut *tx).await?;
    tx.commit().await?;
    visit.clear_cookie(Cookie::Session);
    visit.auth().notify(&user, News::Deleted);
    Ok(ok())
}

pub async fn unlink(Fresh(person): Fresh, visit: Visit, name: Result<Path<String>, PathRejection>) -> Answer {
    let auth = visit.auth();
    let provider = name.ok().and_then(|Path(name)| providers::named(&name)).ok_or(Refusal::NotFound)?;
    let (mut tx, user) = sessions::begin_change(&visit, &person).await?;
    let gone = sqlx::query("DELETE FROM auth_identity WHERE user_id = $1 AND provider = $2")
        .bind(&user.id)
        .bind(provider.name)
        .execute(&mut *tx)
        .await?;
    if gone.rows_affected() == 0 {
        return Err(Refusal::NotFound);
    }
    // Counted here, with the row locked: two of these at once can't both see the other one's.
    let left = db::linked(&mut tx, &user.id).await?;
    if user.password_hash.is_none() && !left.iter().any(|name| auth.settings.client(name).is_some()) {
        return Err(Refusal::LastWayIn);
    }
    // Whoever linked it may still be signed in, and would link it again.
    sessions::end_others(&mut tx, &person.session).await?;
    links::delete_but_owners(&mut tx, &user).await?;
    tx.commit().await?;
    auth.notify(&user, News::Unlinked(provider));
    Ok(ok())
}

pub async fn token(visit: Visit) -> Answer {
    let signer = visit.auth().signer.as_ref().ok_or(Refusal::NotFound)?;
    let person = sessions::find(&visit).await?.ok_or(Refusal::SignedOut)?;
    let (token, expires_at) = signer.sign(&person.user.id, &person.session.id);
    Ok(Json(json!({ "token": token, "expires_at": expires_at })))
}

pub async fn keys(visit: Visit) -> Result<impl IntoResponse, Refusal> {
    let signer = visit.auth().signer.as_ref().ok_or(Refusal::NotFound)?;
    Ok(([(CACHE_CONTROL, "public, max-age=300")], Json(signer.public_keys())))
}
