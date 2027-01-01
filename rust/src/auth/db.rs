//! The connection, and the rows of the shared tables (`schema/`).
//!
//! `sqlx`'s `Any` driver runs the same SQL on SQLite and PostgreSQL. If your app has only one of
//! them, you can swap in `SqlitePool` or `PgPool` here.

use std::{
    ops::{Deref, DerefMut},
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use sqlx::{Any, AnyConnection, AnyPool, Executor, FromRow, Transaction, any::AnyPoolOptions};

use tokio::sync::{Mutex, OwnedMutexGuard};

use super::{refusal::Refusal, secrets};

pub struct Db {
    pool: AnyPool,
    /// Only on SQLite, which has one writer at a time and gives the turn to whoever asks at the right moment.
    /// Here it goes to whoever came first, so nobody waits in vain.
    turn: Option<Arc<Mutex<()>>>,
}

/// A transaction. Dropping it without [`commit`](Tx::commit) undoes it.
pub struct Tx {
    tx: Transaction<'static, Any>,
    _turn: Option<OwnedMutexGuard<()>>,
}

impl Tx {
    pub async fn commit(self) -> Result<(), sqlx::Error> {
        self.tx.commit().await
    }
}

impl Deref for Tx {
    type Target = AnyConnection;

    fn deref(&self) -> &AnyConnection {
        &self.tx
    }
}

impl DerefMut for Tx {
    fn deref_mut(&mut self) -> &mut AnyConnection {
        &mut self.tx
    }
}

#[derive(FromRow)]
pub struct User {
    pub id: String,
    /// `None` when they came with a provider that proves no email.
    pub email: Option<String>,
    pub email_confirmed_at: Option<i64>,
    /// 1 once a mail made the account or took it back. Until then someone else may have been first.
    pub from_mail: i64,
    /// 0 once a provider was taken out: none may link itself any more.
    pub auto_link: i64,
    pub name: Option<String>,
    pub picture: Option<String>,
    pub created_at: i64,
}

impl User {
    /// A new one, that only has an address or a way in at a provider so far.
    pub fn new(email: Option<String>) -> Self {
        User {
            id: secrets::new_id(),
            email,
            email_confirmed_at: None,
            from_mail: 0,
            auto_link: 1,
            name: None,
            picture: None,
            created_at: now(),
        }
    }

    /// Whether the address is only what somebody typed. Without one there is nothing to prove.
    pub fn is_unproven(&self) -> bool {
        self.email.is_some() && self.email_confirmed_at.is_none()
    }

    /// Whether only a provider has proven the address. An earlier holder of it may have come first, so a
    /// password and another email wait for the inbox: with either they would keep the account.
    pub fn must_show_inbox(&self) -> bool {
        self.email.is_some() && self.email_confirmed_at.is_some() && self.from_mail == 0
    }
}

impl Db {
    pub async fn connect(url: &str) -> Result<Self, sqlx::Error> {
        Db::open(url, false).await
    }

    /// `create`: a SQLite file that isn't there yet is made. Otherwise it is an error, so that a typo
    /// in the path doesn't look like an empty database.
    async fn open(url: &str, create: bool) -> Result<Self, sqlx::Error> {
        sqlx::any::install_default_drivers();
        let path = url.strip_prefix("file:");
        let is_sqlite = path.is_some();
        let url = path.map_or(url.to_owned(), |path| sqlite_url(path, create));
        let pool = AnyPoolOptions::new()
            .acquire_timeout(Duration::from_secs(10))
            .after_connect(move |connection, _| {
                Box::pin(async move {
                    if is_sqlite {
                        let wanted = "PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL";
                        connection.execute(wanted).await?;
                    }
                    Ok(())
                })
            })
            .connect(&url)
            .await?;
        Ok(Db { pool, turn: is_sqlite.then(Arc::default) })
    }

    pub fn pool(&self) -> &AnyPool {
        &self.pool
    }

    /// On SQLite it takes the write lock at once: one that reads first and writes later could not wait for
    /// another writer, only fail.
    pub async fn begin(&self) -> Result<Tx, sqlx::Error> {
        let turn = match &self.turn {
            Some(turn) => Some(turn.clone().lock_owned().await),
            None => None,
        };
        let begin = if turn.is_some() { "BEGIN IMMEDIATE" } else { "BEGIN" };
        Ok(Tx { tx: self.pool.begin_with(begin).await?, _turn: turn })
    }

    /// `organizations`: whether their tables are there.
    pub async fn delete_expired(&self, organizations: bool) -> Result<(), sqlx::Error> {
        for statement in [
            "DELETE FROM auth_session WHERE expires_at <= $1",
            "DELETE FROM auth_token WHERE expires_at <= $1",
            "DELETE FROM auth_flow WHERE expires_at <= $1",
            "DELETE FROM auth_limit WHERE resets_at <= $1",
        ] {
            sqlx::query(statement).bind(now()).execute(&self.pool).await?;
        }
        if organizations {
            let statement = "DELETE FROM auth_invitation WHERE expires_at <= $1";
            sqlx::query(statement).bind(now()).execute(&self.pool).await?;
        }
        Ok(())
    }
}

/// The files of one level.
pub struct Level {
    pub sqlite: &'static str,
    pub postgres: &'static str,
}

/// `false` when they were all there already.
pub async fn make_tables(url: &str, sign_in: Level, organizations: Option<Level>) -> Result<bool, sqlx::Error> {
    let db = Db::open(url, true).await?;
    let mut made = false;
    for (level, look) in [
        (Some(sign_in), "SELECT provider FROM auth_account LIMIT 1"),
        (organizations, "SELECT id FROM auth_organization LIMIT 1"),
    ] {
        let Some(level) = level else { continue };
        if sqlx::query(look).fetch_optional(&db.pool).await.is_err() {
            db.pool.execute(if db.turn.is_some() { level.sqlite } else { level.postgres }).await?;
            made = true;
        }
    }
    Ok(made)
}

/// Whole unix seconds, as everywhere in the tables.
pub fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |past| past.as_secs() as i64)
}

/// Starts every transaction that makes or ends a user's sessions, or changes their account. Updating
/// the row makes such transactions wait for each other.
pub async fn lock_user(db: &mut AnyConnection, id: &str) -> Result<Option<User>, sqlx::Error> {
    sqlx::query_as("UPDATE auth_user SET updated_at = $1 WHERE id = $2 RETURNING *")
        .bind(now())
        .bind(id)
        .fetch_optional(db)
        .await
}

pub async fn user_by_email<'c>(
    db: impl Executor<'c, Database = Any>,
    email: &str,
) -> Result<Option<User>, sqlx::Error> {
    sqlx::query_as("SELECT * FROM auth_user WHERE email = $1").bind(email).fetch_optional(db).await
}

pub async fn create_user(db: &mut AnyConnection, user: &User) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO auth_user
           (id, email, email_confirmed_at, from_mail, auto_link, name, picture, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)",
    )
    .bind(&user.id)
    .bind(&user.email)
    .bind(user.email_confirmed_at)
    .bind(user.from_mail)
    .bind(user.auto_link)
    .bind(&user.name)
    .bind(&user.picture)
    .bind(user.created_at)
    .execute(db)
    .await?;
    Ok(())
}

/// Whether a unique key refused this: someone else came first with the same email or account at a provider.
pub fn is_taken(error: &sqlx::Error) -> bool {
    error.as_database_error().is_some_and(|ours| ours.is_unique_violation())
}

/// The ordinary answer for whoever comes second.
pub fn or_taken(answer: Refusal) -> impl FnOnce(sqlx::Error) -> Refusal {
    move |error| if is_taken(&error) { answer } else { error.into() }
}

/// `file:` paths are taken as they are, so every character that means something in an address is escaped.
fn sqlite_url(path: &str, create: bool) -> String {
    let path = path.strip_prefix("//").unwrap_or(path);
    let escaped: String = path
        .bytes()
        .map(|b| match b {
            b'/' | b'.' | b'-' | b'_' | b'~' | b'0'..=b'9' | b'A'..=b'Z' | b'a'..=b'z' => char::from(b).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect();
    format!("sqlite:{escaped}?mode={}", if create { "rwc" } else { "rw" })
}
