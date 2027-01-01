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
    accounts::{self, PASSWORD},
    db::{self, User, now},
    limits,
    links::{self, Purpose},
    mail::News,
    ok, organizations,
    refusal::Refusal,
    sessions::{self, Fresh, SignedIn, session_json, user_json},
    visit::{Cookie, Fields, Text, Visit},
    words,
};

pub async fn methods(visit: Visit) -> Answer {
    let auth = visit.auth();
    let clients = auth.settings.clients.iter();
    let providers: Vec<_> = clients.map(|one| json!({ "id": one.name, "name": one.provider.name })).collect();
    Ok(Json(json!({
        "confirm_email": auth.settings.confirm_email,
        "mail": auth.mailer.is_some(),
        "code": auth.settings.code_key.is_some(),
        "organizations": auth.settings.organizations,
        "providers": providers,
    })))
}

pub async fn session(visit: Visit) -> Answer {
    let Some(SignedIn { user, session }) = sessions::find(&visit).await? else {
        return Ok(Json(json!({ "user": null, "session": null })));
    };
    let mut db = visit.auth().db.pool().acquire().await?;
    Ok(Json(json!({ "user": user_json(&mut db, &user).await?, "session": session_json(&session, &session.id) })))
}

pub async fn sign_out(visit: Visit) -> Answer {
    sessions::sign_out(&visit).await?;
    visit.clear_cookie(Cookie::Session);
    Ok(ok())
}

pub async fn sessions(person: SignedIn, visit: Visit) -> Answer {
    let live = sessions::live(&visit, &person.user.id).await?;
    let list: Vec<_> = live.iter().map(|one| session_json(one, &person.session.id)).collect();
    Ok(Json(json!({ "sessions": list })))
}

pub async fn end_session(
    id: Result<Path<String>, PathRejection>,
    person: Result<SignedIn, Refusal>,
    visit: Visit,
) -> Answer {
    let id = id.ok().map(|Path(id)| id).filter(|id| words::is_id(id)).ok_or(Refusal::NotFound)?;
    let person = person?;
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
    let email = person.user.email.clone().ok_or(Refusal::NoEmail)?;
    // An unproven one is a session from before confirmation was turned on, and must not get a new one this
    // way. In both cases the link in the mail chooses the password.
    if auth.must_prove(&person.user) || person.user.must_show_inbox() {
        auth.need_mail()?;
        auth.mail_confirm(&visit.address(), &email, person.user.id).await;
        return Err(Refusal::ConfirmEmail);
    }
    words::check_password(&typed.password.0, &email)?;
    limits::count_password(auth.db.pool(), &person.user.id).await?;
    let hash = auth.passwords.hash(&typed.password.0).await?;

    let (mut tx, user) = sessions::begin_change(&visit, &person).await?;
    accounts::set_password(&mut tx, &user.id, &hash).await?;
    sessions::put_out(&mut tx, &visit, &user.id, None).await?;
    let answer = sessions::sign_in(tx, &visit, &user, person.session.provider).await?;
    auth.notify_user(&user, News::PasswordChanged);
    Ok(answer)
}

#[derive(Deserialize)]
pub struct NewEmail {
    email: Text,
}

pub async fn change_email(
    typed: Result<Fields<NewEmail>, Refusal>,
    person: Result<Fresh, Refusal>,
    visit: Visit,
) -> Answer {
    let auth = visit.auth();
    auth.need_mail()?;
    let Fields(typed) = typed?;
    let Fresh(person) = person?;
    if let (true, Some(old)) = (person.user.must_show_inbox(), &person.user.email) {
        auth.mail_confirm(&visit.address(), old, person.user.id).await;
        return Err(Refusal::ConfirmEmail);
    }
    let email = words::email(&typed.email.0).ok_or(Refusal::InvalidEmail)?;
    limits::count_asker(auth.db.pool(), &visit.address()).await?;
    limits::count_change(auth.db.pool(), &person.user.id, &email).await?;
    auth.mail_change_email(email, person, visit.clone());
    Ok(ok())
}

#[derive(Deserialize)]
pub struct Token {
    token: Text,
}

/// Only for the account that asked: when the address was mistyped, a stranger holds the link.
pub async fn finish_change_email(Fields(typed): Fields<Token>, person: SignedIn, visit: Visit) -> Answer {
    let auth = visit.auth();
    let link = links::look_for(auth.db.pool(), &typed.token.0, Purpose::ChangeEmail).await?;
    if link.user_id.as_ref() != Some(&person.user.id) {
        return Err(Refusal::InvalidToken);
    }

    let (mut tx, before) = sessions::begin_change(&visit, &person).await?;
    if !links::use_up(&mut tx, &link.token_hash).await? {
        return Err(Refusal::InvalidToken);
    }
    let user: User = sqlx::query_as(
        "UPDATE auth_user SET email = $1, email_confirmed_at = $2, from_mail = 1 WHERE id = $3 RETURNING *",
    )
    .bind(&link.email)
    .bind(now())
    .bind(&before.id)
    .fetch_one(&mut *tx)
    .await
    .map_err(db::or_taken(Refusal::EmailTaken))?;
    sessions::put_out(&mut tx, &visit, &user.id, None).await?;
    let answer = sessions::sign_in(tx, &visit, &user, person.session.provider).await?;
    auth.notify_user(&before, News::EmailChanged);
    Ok(answer)
}

pub async fn delete_user(Fresh(person): Fresh, visit: Visit) -> Answer {
    let (mut tx, user) = sessions::begin_change(&visit, &person).await?;
    if visit.auth().settings.organizations {
        organizations::leave_all(&mut tx, &user.id).await?;
    }
    // Everything else goes with it: ON DELETE CASCADE.
    sqlx::query("DELETE FROM auth_user WHERE id = $1").bind(&user.id).execute(&mut *tx).await?;
    tx.commit().await?;
    visit.clear_cookie(Cookie::Session);
    visit.auth().notify_user(&user, News::Deleted);
    Ok(ok())
}

pub async fn unlink(name: Result<Path<String>, PathRejection>, person: Result<Fresh, Refusal>, visit: Visit) -> Answer {
    let auth = visit.auth();
    let name = name.ok().map(|Path(name)| name).filter(|name| name != PASSWORD).ok_or(Refusal::NotFound)?;
    let Fresh(person) = person?;
    let (mut tx, user) = sessions::begin_change(&visit, &person).await?;
    // Counted here, with the row locked: two of these at once can't both see the other one's.
    let linked = accounts::of(&mut tx, &user.id).await?;
    let (gone, left): (Vec<_>, Vec<_>) = linked.into_iter().partition(|account| account.provider == name);
    if gone.is_empty() {
        return Err(Refusal::NotFound);
    }
    // A code is a way in as well, once a mail has shown that the inbox is theirs.
    let has_code = auth.settings.code_key.is_some() && user.from_mail == 1;
    if !has_code && !left.iter().any(|account| auth.is_open(account)) {
        return Err(Refusal::LastWayIn);
    }
    accounts::remove(&mut tx, &user.id, &name).await?;
    // Whoever linked it may still be signed in, even with a copy of this token, and would link it again. Or
    // it would link itself.
    sqlx::query("UPDATE auth_user SET auto_link = 0 WHERE id = $1").bind(&user.id).execute(&mut *tx).await?;
    sessions::put_out(&mut tx, &visit, &user.id, Some(&person.session)).await?;
    sessions::forget_provider(&mut tx, &user.id, &name).await?;
    let token = sessions::change_token(&mut tx, &person.session).await?;
    tx.commit().await?;
    let Json(mut answer) = ok();
    visit.hand_over(&mut answer, &token, person.session.expires_at - now());
    auth.notify_user(&user, News::Unlinked(auth.settings.label(&name)));
    Ok(Json(answer))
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
