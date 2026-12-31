//! Hashing and checking passwords.

use std::{sync::Arc, thread};

use argon2::{
    Algorithm, Argon2, Params, Version,
    password_hash::{PasswordHasher, PasswordVerifier, phc::PasswordHash},
};
use tokio::{sync::Semaphore, task};

use super::refusal::Refusal;

const MEMORY_KIB: u32 = 19 * 1024;
const PASSES: u32 = 2;
const LANES: u32 = 1;

pub struct Passwords {
    /// Each hash takes 19 MiB and a whole processor: only a few at a time, the rest wait.
    turns: Arc<Semaphore>,
    /// Checked when there is no real hash, so an unknown address takes just as long.
    dummy: String,
}

impl Passwords {
    pub fn new() -> Result<Self, String> {
        let at_once = thread::available_parallelism().map_or(1, |n| n.get());
        let dummy = make_hash("nobody has this password")?;
        Ok(Passwords { turns: Arc::new(Semaphore::new(at_once)), dummy })
    }

    pub async fn hash(&self, password: &str) -> Result<String, Refusal> {
        let password = password.to_owned();
        self.in_turn(move || make_hash(&password)).await?.map_err(Refusal::Internal)
    }

    /// `stored` is `None` when there is no account, or no password on it.
    pub async fn verify(&self, stored: Option<&str>, password: &str) -> Result<bool, Refusal> {
        let known = stored.is_some();
        let stored = stored.unwrap_or(&self.dummy).to_owned();
        let password = password.to_owned();
        let right = self
            .in_turn(move || {
                // The cost comes from the stored hash, not from the settings above.
                PasswordHash::new(&stored)
                    .is_ok_and(|hash| Argon2::default().verify_password(password.as_bytes(), &hash).is_ok())
            })
            .await?;
        Ok(right && known)
    }

    /// Off the async threads. The turn is given back by the work itself, so a browser that hangs up
    /// doesn't let the next one start early.
    async fn in_turn<T: Send + 'static>(&self, work: impl FnOnce() -> T + Send + 'static) -> Result<T, Refusal> {
        let broke = |error: &dyn std::fmt::Display| Refusal::Internal(format!("password hashing: {error}"));
        let turn = self.turns.clone().acquire_owned().await.map_err(|error| broke(&error))?;
        task::spawn_blocking(move || {
            let _turn = turn;
            work()
        })
        .await
        .map_err(|error| broke(&error))
    }
}

/// Whether a hash was made with other settings than ours.
pub fn is_outdated(hash: &str) -> bool {
    !hash.starts_with(&format!("$argon2id$v=19$m={MEMORY_KIB},t={PASSES},p={LANES}$"))
}

fn make_hash(password: &str) -> Result<String, String> {
    let settings = Params::new(MEMORY_KIB, PASSES, LANES, None).map_err(|error| error.to_string())?;
    Argon2::new(Algorithm::Argon2id, Version::V0x13, settings)
        .hash_password(password.as_bytes()) // with a new random salt of 16 bytes
        .map(|hash| hash.to_string())
        .map_err(|error| error.to_string())
}
