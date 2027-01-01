//! Signing up and in with an email and a password, and the links that prove an inbox.

use axum::Json;
use serde::Deserialize;
use serde_json::json;

use super::{
    Answer, accounts,
    db::{self, Tx, User, now},
    limits,
    links::{self, Purpose},
    mail::News,
    ok, password,
    refusal::Refusal,
    sessions,
    visit::{Fields, Text, Visit},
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
    limits::count_asker(auth.db.pool(), &visit.address()).await?;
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
    let user = User { name, ..User::new(Some(email)) };
    db::create_user(&mut tx, &user).await.map_err(db::or_taken(Refusal::EmailTaken))?;
    accounts::set_password(&mut tx, &user.id, &hash).await?;
    sessions::sign_in(tx, visit, &user, None).await
}

#[derive(Deserialize)]
pub struct FinishSignUp {
    token: Text,
    password: Text,
    name: Option<Text>,
}

pub async fn finish_sign_up(Fields(typed): Fields<FinishSignUp>, visit: Visit) -> Answer {
    let auth = visit.auth();
    let link = links::look_for(auth.db.pool(), &typed.token.0, Purpose::SignUp).await?;
    let email = link.email;
    words::check_password(&typed.password.0, &email)?;
    let name = words::name(typed.name.as_ref().map(|name| name.0.as_str()))?;
    limits::count_password(auth.db.pool(), &link.token_hash).await?;
    let hash = auth.passwords.hash(&typed.password.0).await?;

    let user = User { email_confirmed_at: Some(now()), from_mail: 1, name, ..User::new(Some(email.clone())) };
    let mut tx = auth.db.begin().await?;
    // The user first: the unique email makes two links for one address wait for each other. The other
    // way round each would hold the row the other needs.
    db::create_user(&mut tx, &user).await.map_err(db::or_taken(Refusal::EmailTaken))?;
    if !links::use_up(&mut tx, &link.token_hash).await? {
        return Err(Refusal::InvalidToken);
    }
    accounts::set_password(&mut tx, &user.id, &hash).await?;
    links::delete_sign_ups(&mut tx, &email).await?;
    sessions::sign_in(tx, &visit, &user, None).await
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
        Ok(sessions::sign_in(tx, &visit, &user, None).await?)
    };
    limits::forgive_sign_in(auth.db.pool(), &address, &email).await;
    if answer.is_err() {
        auth.mail_confirm(&address, &email, user.id).await;
    }
    answer
}

enum Attempt {
    /// With a transaction that holds the user's row, so the password can't change before it ends.
    Right(Tx, Box<User>),
    Wrong,
    /// Right a moment ago, but the stored hash is another one by now: look again.
    Changed,
}

async fn try_password(visit: &Visit, email: Option<&str>, typed: &str) -> Result<Attempt, Refusal> {
    let auth = visit.auth();
    // One query, also for an address without an account: a second one would take time that tells.
    let found: Option<(String, String)> = sqlx::query_as(
        "SELECT user_id, password_hash FROM auth_user JOIN auth_account ON user_id = auth_user.id
         WHERE email = $1 AND provider = 'password'",
    )
    .bind(email.unwrap_or_default())
    .fetch_optional(auth.db.pool())
    .await?;
    let right = auth.passwords.verify(found.as_ref().map(|(_, stored)| stored.as_str()), typed).await?;
    let (Some((user_id, stored)), true) = (&found, right) else { return Ok(Attempt::Wrong) };

    let ours = if password::is_outdated(stored) { auth.passwords.hash(typed).await? } else { stored.clone() };
    let mut tx = auth.db.begin().await?;
    let Some(user) = db::lock_user(&mut tx, user_id).await? else { return Ok(Attempt::Changed) };
    let still = sqlx::query(
        "UPDATE auth_account SET password_hash = $1
         WHERE user_id = $2 AND provider = 'password' AND password_hash = $3",
    )
    .bind(ours)
    .bind(user_id)
    .bind(stored)
    .execute(&mut *tx)
    .await?;
    Ok(if still.rows_affected() > 0 { Attempt::Right(tx, Box::new(user)) } else { Attempt::Changed })
}

#[derive(Deserialize)]
pub struct Reset {
    email: Text,
}

pub async fn reset(typed: Result<Fields<Reset>, Refusal>, visit: Visit) -> Answer {
    let auth = visit.auth();
    auth.need_mail()?;
    let Fields(typed) = typed?;
    let email = words::email(&typed.email.0).ok_or(Refusal::InvalidEmail)?;
    limits::count_asker(auth.db.pool(), &visit.address()).await?;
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
    let link = links::look_for(auth.db.pool(), &typed.token.0, Purpose::ResetPassword).await?;
    words::check_password(&typed.password.0, &link.email)?;
    limits::count_password(auth.db.pool(), &link.token_hash).await?;
    let hash = auth.passwords.hash(&typed.password.0).await?;

    let mut tx = auth.db.begin().await?;
    // Asked again, now that we hold the row: `links::look` says why.
    let user: Option<User> = sqlx::query_as(
        "UPDATE auth_user SET updated_at = $1 WHERE email = $2 AND (id = $3 OR from_mail = 0) RETURNING *",
    )
    .bind(now())
    .bind(&link.email)
    .bind(&link.user_id)
    .fetch_optional(&mut *tx)
    .await?;
    let user = user.ok_or(Refusal::InvalidToken)?;
    if !links::use_up(&mut tx, &link.token_hash).await? {
        return Err(Refusal::InvalidToken);
    }
    let is_first = user.from_mail == 0;
    let mut gone = if is_first { accounts::take_back(&mut tx, &visit, &user).await? } else { Vec::new() };
    accounts::set_password(&mut tx, &user.id, &hash).await?;
    sessions::put_out(&mut tx, &visit, &user.id, None).await?;
    links::delete_shown(&mut tx, &user.id, &link.email).await?;
    let mut left = accounts::of(&mut tx, &user.id).await?;
    tx.commit().await?;

    // The cookie stays: it may be another account's.
    gone.retain(|provider| provider != accounts::PASSWORD); // the new one says enough about the old one
    left.retain(|account| !account.is_password());
    let unlinked = gone.iter().map(|provider| auth.settings.label(provider)).collect();
    auth.notify(&link.email, News::PasswordReset { linked: auth.open_ways(&left), unlinked });
    limits::forgive_reset(auth.db.pool(), &visit.address(), &link.email).await;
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
