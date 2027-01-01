//! The ways into an account: a password, and accounts at providers. Each is a row of `auth_account`.

use sqlx::{AnyConnection, FromRow};

use super::{
    Auth,
    db::{User, now},
    sessions,
    visit::Visit,
};

/// What `provider` says for a password. No provider may ever have this name.
pub const PASSWORD: &str = "password";
/// The same, in a notice.
pub const A_PASSWORD: &str = "A password";

#[derive(FromRow)]
pub struct Account {
    pub provider: String,
    /// Permanent there. For a password it is the user's own id.
    pub provider_user_id: String,
}

impl Account {
    pub fn is_password(&self) -> bool {
        self.provider == PASSWORD
    }
}

pub async fn of(db: &mut AnyConnection, user_id: &str) -> Result<Vec<Account>, sqlx::Error> {
    sqlx::query_as("SELECT provider, provider_user_id FROM auth_account WHERE user_id = $1 ORDER BY provider")
        .bind(user_id)
        .fetch_all(db)
        .await
}

/// Whose this account at a provider is. Found by its permanent id, never by an email.
pub async fn owner(db: &mut AnyConnection, provider: &str, id: &str) -> Result<Option<String>, sqlx::Error> {
    sqlx::query_scalar("SELECT user_id FROM auth_account WHERE provider = $1 AND provider_user_id = $2")
        .bind(provider)
        .bind(id)
        .fetch_optional(db)
        .await
}

/// What became of linking an account at a provider.
pub enum Linked {
    Now,
    /// It is theirs already.
    Before,
    /// By someone else, or this user has another one there.
    Taken,
}

/// The unique keys decide, also when two come at once. Never an error: on PostgreSQL that would end the
/// transaction.
pub async fn link(db: &mut AnyConnection, provider: &str, id: &str, user_id: &str) -> Result<Linked, sqlx::Error> {
    let done = sqlx::query(
        "INSERT INTO auth_account (provider, provider_user_id, user_id, created_at) VALUES ($1, $2, $3, $4)
         ON CONFLICT DO NOTHING",
    )
    .bind(provider)
    .bind(id)
    .bind(user_id)
    .bind(now())
    .execute(&mut *db)
    .await?;
    if done.rows_affected() > 0 {
        return Ok(Linked::Now);
    }
    let is_theirs = owner(db, provider, id).await?.is_some_and(|owner| owner == user_id);
    Ok(if is_theirs { Linked::Before } else { Linked::Taken })
}

pub async fn remove(db: &mut AnyConnection, user_id: &str, provider: &str) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM auth_account WHERE user_id = $1 AND provider = $2")
        .bind(user_id)
        .bind(provider)
        .execute(db)
        .await?;
    Ok(())
}

/// The first one, or another in its place.
pub async fn set_password(db: &mut AnyConnection, user_id: &str, hash: &str) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO auth_account (provider, provider_user_id, user_id, password_hash, created_at)
         VALUES ('password', $1, $1, $2, $3)
         ON CONFLICT (provider, provider_user_id) DO UPDATE SET password_hash = excluded.password_hash",
    )
    .bind(user_id)
    .bind(hash)
    .bind(now())
    .execute(db)
    .await?;
    Ok(())
}

/// The first time that somebody shows the inbox. Whoever used the account before may have been someone else,
/// such as an earlier holder of the address, so every way in goes, and no provider links itself again. The one
/// that this browser came in with is this person's own. Says what went, the password first.
pub async fn take_back(db: &mut AnyConnection, visit: &Visit, user: &User) -> Result<Vec<String>, sqlx::Error> {
    let own = sessions::came_with(db, visit, &user.id).await?;
    let gone = sqlx::query_scalar("DELETE FROM auth_account WHERE user_id = $1 AND provider <> $2 RETURNING provider");
    let mut gone: Vec<String> = gone.bind(&user.id).bind(own.unwrap_or_default()).fetch_all(&mut *db).await?;
    gone.sort_by_key(|provider| (provider != PASSWORD, provider.clone()));
    let lost_a_provider = gone.iter().any(|provider| provider != PASSWORD);
    sqlx::query("UPDATE auth_user SET email_confirmed_at = $1, from_mail = 1, auto_link = $2 WHERE id = $3")
        .bind(now())
        .bind(if lost_a_provider { 0 } else { user.auto_link })
        .bind(&user.id)
        .execute(db)
        .await?;
    Ok(gone)
}

impl Auth {
    /// Whether it lets someone in now: not when its provider is off, or was another server when it was linked.
    pub fn is_open(&self, account: &Account) -> bool {
        account.is_password()
            || self.settings.client(&account.provider).is_some_and(|client| client.opens(&account.provider_user_id))
    }

    /// What opens an account now, in words for its owner, the password first.
    pub fn open_ways(&self, accounts: &[Account]) -> Vec<String> {
        let open = accounts.iter().filter(|account| self.is_open(account));
        let (passwords, providers): (Vec<_>, Vec<_>) = open.partition(|account| account.is_password());
        let passwords = passwords.iter().map(|_| A_PASSWORD.to_owned());
        passwords.chain(providers.iter().map(|account| self.settings.label(&account.provider))).collect()
    }
}
