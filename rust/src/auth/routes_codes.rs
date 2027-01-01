//! Signing in with eight digits from a mail. Few enough to guess, so three things guard them: only the browser
//! that asked can use one, it has five tries, and what the database keeps is made with a key.

use axum::Json;
use serde::Deserialize;
use sqlx::AnyPool;

use super::{
    Answer, accounts,
    db::{self, User, now},
    limits,
    links::{self, Purpose},
    mail::News,
    ok,
    refusal::Refusal,
    secrets, sessions,
    visit::{Cookie, Fields, Text, Visit},
    words,
};

const CODE_SECONDS: i64 = 10 * 60;

#[derive(Deserialize)]
pub struct Ask {
    email: Text,
}

/// Never looks for an account: every address gets a code, so nothing can tell.
pub async fn ask(typed: Result<Fields<Ask>, Refusal>, visit: Visit) -> Answer {
    let auth = visit.auth();
    let key = auth.settings.code_key.as_ref().ok_or(Refusal::MethodOff)?;
    let Fields(typed) = typed?;
    let email = words::email(&typed.email.0).ok_or(Refusal::InvalidEmail)?;
    limits::count_code_mail(auth.db.pool(), &visit.address(), &email).await?;

    let (browser, code) = (secrets::new_secret(), secrets::new_code());
    let token_hash = secrets::hash_code(key, &browser, &code);
    links::save(&mut *auth.db.pool().acquire().await?, &token_hash, Purpose::SignIn, &email, None).await?;
    let Json(mut answer) = ok();
    if visit.is_app() {
        answer["request"] = browser.into();
    } else {
        visit.set_cookie(Cookie::Code, &browser, CODE_SECONDS);
    }
    auth.mail_code(email, code);
    Ok(Json(answer))
}

#[derive(Deserialize)]
pub struct Finish {
    code: Text,
    /// What an app got when it asked. From a browser it counts for nothing.
    request: Option<Text>,
}

pub async fn finish(typed: Result<Fields<Finish>, Refusal>, visit: Visit) -> Answer {
    let auth = visit.auth();
    let key = auth.settings.code_key.as_ref().ok_or(Refusal::MethodOff)?;
    let Fields(typed) = typed?;
    let browser = if visit.is_app() {
        Some(typed.request.ok_or(Refusal::InvalidRequest)?.0).filter(|secret| secret.len() == 43)
    } else {
        visit.cookie(Cookie::Code).map(str::to_owned)
    };
    let browser = browser.ok_or(Refusal::InvalidCode)?;
    limits::count_code(auth.db.pool(), &visit.address(), &secrets::hash(&browser)).await?;

    // People type it the way the mail shows it.
    let code: String = typed.code.0.chars().filter(|c| !c.is_whitespace() && *c != '-').collect();
    let token_hash = secrets::hash_code(key, &browser, &code);
    let email = sent_to(auth.db.pool(), &token_hash).await?.ok_or(Refusal::InvalidCode)?;
    let answer = match come_in(&visit, &token_hash, &email).await {
        // Somebody else made this account a moment ago, so it is there now.
        Err(Refusal::EmailTaken) => come_in(&visit, &token_hash, &email).await?,
        other => other?,
    };
    visit.clear_cookie(Cookie::Code);
    limits::forgive_code(auth.db.pool(), &visit.address(), &email).await;
    Ok(answer)
}

/// Looks without using it up.
async fn sent_to(db: &AnyPool, token_hash: &str) -> Result<Option<String>, sqlx::Error> {
    sqlx::query_scalar("SELECT email FROM auth_token WHERE token_hash = $1 AND purpose = 'sign_in' AND expires_at > $2")
        .bind(token_hash)
        .bind(now())
        .fetch_optional(db)
        .await
}

/// The code shows that this person has the inbox right now. What was in the account before stays only when
/// somebody had proven the address.
async fn come_in(visit: &Visit, token_hash: &str, email: &str) -> Answer {
    let auth = visit.auth();
    let mut tx = auth.db.begin().await?;
    let found: Option<User> = sqlx::query_as("UPDATE auth_user SET updated_at = $1 WHERE email = $2 RETURNING *")
        .bind(now())
        .bind(email)
        .fetch_optional(&mut *tx)
        .await?;
    let mut news = None;
    let user = match found {
        Some(user) if user.is_unproven() => {
            let gone = accounts::take_back(&mut tx, visit, &user).await?;
            sessions::put_out(&mut tx, visit, &user.id, None).await?;
            news = Some(News::TakenBack(gone.iter().map(|provider| auth.settings.label(provider)).collect()));
            User { email_confirmed_at: Some(now()), from_mail: 1, ..user }
        }
        // Only a provider proved it. Taking that out would lose it for everyone who once uses a code.
        Some(user) if user.from_mail == 0 => {
            news = Some(News::CameWithCode(auth.open_ways(&accounts::of(&mut tx, &user.id).await?)));
            user
        }
        Some(user) => user,
        None => {
            let user = User { email_confirmed_at: Some(now()), from_mail: 1, ..User::new(Some(email.to_owned())) };
            db::create_user(&mut tx, &user).await.map_err(db::or_taken(Refusal::EmailTaken))?;
            links::delete_sign_ups(&mut tx, email).await?;
            user
        }
    };
    if !links::use_up(&mut tx, token_hash).await? {
        return Err(Refusal::InvalidCode);
    }
    let answer = sessions::sign_in(tx, visit, &user, None).await?;
    if let Some(news) = news {
        auth.notify_user(&user, news);
    }
    Ok(answer)
}
