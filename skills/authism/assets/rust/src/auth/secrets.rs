//! Random secrets, and the hashes that are stored instead of them.

use aws_lc_rs::{digest, hmac, rand};
use base64::{Engine, prelude::BASE64_URL_SAFE_NO_PAD};

/// 32 bytes from the system's secure random source, as 43 characters.
pub fn new_secret() -> String {
    BASE64_URL_SAFE_NO_PAD.encode(random::<32>())
}

/// A name for a row, not a secret: 128 random bits.
pub fn new_id() -> String {
    hex(&random::<16>())
}

/// What the database keeps. A fast hash is enough: nobody guesses 256 random bits.
pub fn hash(secret: &str) -> String {
    hex(sha256(secret).as_ref())
}

/// Eight digits, each of the hundred million equally likely.
pub fn new_code() -> String {
    const MOST: u32 = 100_000_000;
    loop {
        let number = u32::from_be_bytes(random::<4>());
        // The numbers at the end don't fill a whole round, and would make the first codes likelier.
        if number < u32::MAX - u32::MAX % MOST {
            return format!("{:08}", number % MOST);
        }
    }
}

/// What the database keeps of a code. With a key that isn't in the database: whoever reads the table would
/// otherwise find eight digits by trying them all.
pub fn hash_code(key: &[u8; 32], browser: &str, code: &str) -> String {
    let key = hmac::Key::new(hmac::HMAC_SHA256, key);
    hex(hmac::sign(&key, format!("{browser}.{code}").as_bytes()).as_ref())
}

/// The PKCE challenge for a verifier.
pub fn challenge(verifier: &str) -> String {
    BASE64_URL_SAFE_NO_PAD.encode(sha256(verifier))
}

pub fn sha256(text: &str) -> digest::Digest {
    digest::digest(&digest::SHA256, text.as_bytes())
}

/// Stops the request when the system has no randomness: a guessable secret would be worse.
fn random<const N: usize>() -> [u8; N] {
    let mut bytes = [0; N];
    rand::fill(&mut bytes).expect("the system's random source failed");
    bytes
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}
