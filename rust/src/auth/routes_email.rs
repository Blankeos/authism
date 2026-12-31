//! Signing up and in with an email and a password, and the links that prove an inbox.

use axum::Json;
use serde::Deserialize;
use serde_json::json;
use sqlx::{Any, AnyConnection, Transaction};

use super::{
    Answer,
    db::{self, User, now},
    limits,
    links::{self, Purpose},
    mail::News,
    ok, password,
    refusal::Refusal,
    sessions,
    visit::{Cookie, Fields, Text, Visit},
    words,
};

#[derive(Deserialize)]
pub struct SignUp {
    email: Text,
    password: Option<Text>,
    name: Option<Text>,
}

pub async fn sign_up(Fields(typed): Fields<SignUp>, visit: Visit) -> Answer {
    let auth = visit.auth();
    if !auth.settings.confirm_email {
        return sign_up_at_once(typed, &visit).await;
    }
    let email = words::email(&typed.email.0).ok_or(Refusal::InvalidEmail)?;
    limits::count_mail(auth.db.pool(), &visit.address(), Purpose::SignUp, &email).await?;
    // The answer doesn't wait for the lookup, so it can't tell who has an account.
    auth.mail_sign_up(email);
    Ok(ok())
}

/// With confirmation off: an account straight away, with an address nobody has proven.
async fn sign_up_at_once(typed: SignUp, visit: &Visit) -> Answer {
    let auth = visit.auth();
    let password = typed.password.ok_or(Refusal::InvalidRequest)?.0;
    let email = words::email(&typed.email.0).ok_or(Refusal::InvalidEmail)?;
    words::check_password(&password, &email)?;
    let name = words::name(typed.name.as_ref().map(|name| name.0.as_str()))?;
    limits::count_sign_up(auth.db.pool(), &visit.address()).await?;
    let hash = auth.passwords.hash(&password).await?;

    let mut tx = auth.db.begin().await?;
    let user = User { name, password_hash: Some(hash), ..User::new(Some(email)) };
    create_user(&mut tx, &user).await.map_err(db::or_taken(Refusal::EmailTaken))?;
    sessions::sign_in(tx, visit, &user).await
}

#[derive(Deserialize)]
pub struct FinishSignUp {
    token: Text,
    password: Text,
    name: Option<Text>,
}

pub async fn finish_sign_up(Fields(typed): Fields<FinishSignUp>, visit: Visit) -> Answer {
    let auth = visit.auth();
    let token = &typed.token.0;
    let email = links::look_for(auth.db.pool(), token, Purpose::SignUp).await?.email;
    words::check_password(&typed.password.0, &email)?;
    let name = words::name(typed.name.as_ref().map(|name| name.0.as_str()))?;
    let hash = auth.passwords.hash(&typed.password.0).await?;

    let user = User {
        email_confirmed_at: Some(now()),
        from_mail: 1,
        name,
        password_hash: Some(hash),
        ..User::new(Some(email.clone()))
    };
    let mut tx = auth.db.begin().await?;
    // The user first: the unique email makes two links for one address wait for each other. The other
    // way round each would hold the row the other needs.
    create_user(&mut tx, &user).await.map_err(db::or_taken(Refusal::EmailTaken))?;
    links::use_up(&mut tx, token, Purpose::SignUp).await?;
    links::delete_sign_ups(&mut tx, &email).await?;
    sessions::sign_in(tx, &visit, &user).await
}

pub async fn create_user(db: &mut AnyConnection, user: &User) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO auth_user
           (id, email, email_confirmed_at, from_mail, auto_link, name, picture, password_hash, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)",
    )
    .bind(&user.id)
    .bind(&user.email)
    .bind(user.email_confirmed_at)
    .bind(user.from_mail)
    .bind(user.auto_link)
    .bind(&user.name)
    .bind(&user.picture)
    .bind(&user.password_hash)
    .bind(user.created_at)
    .execute(db)
    .await?;
    Ok(())
}

#[derive(Deserialize)]
pub struct SignIn {
    email: Text,
    password: Text,
}

pub async fn sign_in(Fields(typed): Fields<SignIn>, visit: Visit) -> Answer {
    let auth = visit.auth();
    let email = words::email(&typed.email.0);
    let address = visit.address();
    limits::count_sign_in(auth.db.pool(), &address, email.as_deref()).await?;

    let mut attempt = try_password(&visit, email.as_deref(), &typed.password.0).await?;
    if matches!(attempt, Attempt::Changed) {
        attempt = try_password(&visit, email.as_deref(), &typed.password.0).await?;
    }
    let (Attempt::Right(tx, user), Some(email)) = (attempt, email) else { return Err(Refusal::InvalidCredentials) };

    let answer = if auth.must_prove(&user) {
        tx.commit().await?;
        Err(Refusal::ConfirmEmail)
    } else {
        Ok(sessions::sign_in(tx, &visit, &user).await?)
    };
    limits::forgive_sign_in(auth.db.pool(), &address, &email).await?;
    if answer.is_err() {
        auth.mail_confirm(&address, &email, user.id).await;
    }
    answer
}

enum Attempt {
    /// With a transaction that holds the user's row, so the password can't change before it ends.
    Right(Transaction<'static, Any>, Box<User>),
    Wrong,
    /// Right a moment ago, but the stored hash is another one by now: look again.
    Changed,
}

async fn try_password(visit: &Visit, email: Option<&str>, typed: &str) -> Result<Attempt, Refusal> {
    let auth = visit.auth();
    let user = match email {
        Some(email) => db::user_by_email(auth.db.pool(), email).await?,
        None => None,
    };
    let stored = user.as_ref().and_then(|user| user.password_hash.as_deref());
    let right = auth.passwords.verify(stored, typed).await?;
    let (Some(user), Some(stored), true) = (&user, stored, right) else { return Ok(Attempt::Wrong) };

    let ours = if password::is_outdated(stored) { auth.passwords.hash(typed).await? } else { stored.to_owned() };
    let mut tx = auth.db.begin().await?;
    let user = sqlx::query_as(
        "UPDATE auth_user SET updated_at = $1, password_hash = $2 WHERE id = $3 AND password_hash = $4 RETURNING *",
    )
    .bind(now())
    .bind(ours)
    .bind(&user.id)
    .bind(stored)
    .fetch_optional(&mut *tx)
    .await?;
    Ok(user.map_or(Attempt::Changed, |user| Attempt::Right(tx, Box::new(user))))
}

#[derive(Deserialize)]
pub struct Reset {
    email: Text,
}

pub async fn reset(Fields(typed): Fields<Reset>, visit: Visit) -> Answer {
    let auth = visit.auth();
    if auth.mailer.is_none() {
        return Err(Refusal::MethodOff);
    }
    let email = words::email(&typed.email.0).ok_or(Refusal::InvalidEmail)?;
    limits::count_mail(auth.db.pool(), &visit.address(), Purpose::ResetPassword, &email).await?;
    auth.mail_reset(email);
    Ok(ok())
}

#[derive(Deserialize)]
pub struct FinishReset {
    token: Text,
    password: Text,
}

pub async fn finish_reset(Fields(typed): Fields<FinishReset>, visit: Visit) -> Answer {
    let auth = visit.auth();
    let token = &typed.token.0;
    let link = links::look_for(auth.db.pool(), token, Purpose::ResetPassword).await?;
    words::check_password(&typed.password.0, &link.email)?;
    let hash = auth.passwords.hash(&typed.password.0).await?;

    let mut tx = auth.db.begin().await?;
    let before = match &link.user_id {
        Some(id) => db::lock_user(&mut tx, id).await?,
        None => None,
    };
    // The address must still be the account's: a link to an old inbox opens nothing.
    let before = before.filter(|user| user.email.as_ref() == Some(&link.email)).ok_or(Refusal::InvalidToken)?;
    links::use_up(&mut tx, token, Purpose::ResetPassword).await?;
    // Nobody has shown this account an inbox yet. Whoever used it before may have been someone else, such
    // as an earlier holder of the address, so their providers go, and none links itself again.
    let is_first = before.from_mail == 0;
    let unlinked = if is_first { db::unlink_all(&mut tx, &before.id).await? } else { Vec::new() };
    let user: User = sqlx::query_as(
        "UPDATE auth_user SET password_hash = $1, email_confirmed_at = COALESCE(email_confirmed_at, $2),
           from_mail = 1, auto_link = $3
         WHERE id = $4 RETURNING *",
    )
    .bind(hash)
    .bind(now())
    .bind(if unlinked.is_empty() { before.auto_link } else { 0 })
    .bind(&before.id)
    .fetch_one(&mut *tx)
    .await?;
    sessions::end_all(&mut tx, &user.id).await?;
    links::delete_all(&mut tx, &user.id).await?;
    let linked = db::linked(&mut tx, &user.id).await?;
    tx.commit().await?;

    visit.clear_cookie(Cookie::Session);
    auth.notify(&user, News::PasswordReset { linked, unlinked });
    limits::forgive_reset(auth.db.pool(), &visit.address(), &link.email).await?;
    Ok(ok())
}

#[derive(Deserialize)]
pub struct Token {
    token: Text,
}

/// For the page a link opens: which address is it for? Uses nothing up.
pub async fn look_at_link(Fields(typed): Fields<Token>, visit: Visit) -> Answer {
    let link = links::look(visit.auth().db.pool(), &typed.token.0).await?;
    Ok(Json(json!({ "purpose": link.purpose, "email": link.email })))
}
