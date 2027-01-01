//! Every way a request can be refused, and what the answer looks like.

use std::{
    fmt::Display,
    io::{Write, stderr},
};

use axum::{
    Json,
    http::{HeaderValue, StatusCode, header::RETRY_AFTER},
    response::{IntoResponse, Response},
};
use serde_json::json;

#[derive(Debug)]
pub enum Refusal {
    InvalidRequest,
    InvalidEmail,
    /// With the reason, in words for the person.
    WeakPassword(&'static str),
    InvalidToken,
    InvalidCode,
    SignedOut,
    InvalidCredentials,
    CrossSite,
    SignInAgain,
    ConfirmEmail,
    /// The same while mail is off, so no link is on its way.
    ConfirmEmailWithoutMail,
    NotAllowed,
    OtherEmail,
    NotFound,
    MethodOff,
    EmailTaken,
    LastWayIn,
    NoEmail,
    AlreadyLinked,
    LastOwner,
    AlreadyMember,
    TooLarge,
    NotJson,
    /// With the seconds to wait.
    TooManyRequests(i64),
    /// Something broke on our side. The text goes to the log, never to the browser.
    Internal(String),
}

impl Refusal {
    fn parts(&self) -> (StatusCode, &'static str, &'static str) {
        use Refusal::*;
        let (status, code, message) = match self {
            InvalidRequest => {
                (400, "invalid_request", "That request is missing something, or has something odd in it.")
            }
            InvalidEmail => (400, "invalid_email", "That doesn't look like an email address."),
            WeakPassword(why) => (400, "weak_password", *why),
            InvalidToken => (400, "invalid_token", "That link is old or was already used. Ask for a new one."),
            InvalidCode => (400, "invalid_code", "That code is wrong, old or was already used. Ask for a new one."),
            SignedOut => (401, "signed_out", "Sign in first."),
            InvalidCredentials => (401, "invalid_credentials", "That email and password don't match."),
            CrossSite => (403, "cross_site", "That request came from another site."),
            SignInAgain => (403, "sign_in_again", "Sign in again to do this."),
            ConfirmEmail => (403, "confirm_email", "Confirm your email first. We sent you a link."),
            ConfirmEmailWithoutMail => (403, "confirm_email", "Your email has to be confirmed first."),
            NotAllowed => (403, "not_allowed", "Your role there doesn't let you do this."),
            OtherEmail => (403, "other_email", "This invitation is for another email. Sign in with that one."),
            NotFound => (404, "not_found", "There is nothing here."),
            MethodOff => (404, "method_off", "That isn't turned on here."),
            EmailTaken => (409, "email_taken", "That address already has an account."),
            LastWayIn => (409, "last_way_in", "That is your only way to sign in. Add another one first."),
            NoEmail => (409, "no_email", "Add an email first. A password needs one to go with it."),
            AlreadyLinked => {
                (409, "already_linked", "That account is linked to someone, or you have another one there.")
            }
            LastOwner => (
                409,
                "last_owner",
                "Someone has to own it. Make someone else an owner first, or delete the organization.",
            ),
            AlreadyMember => (409, "already_member", "They are in it already."),
            TooLarge => (413, "too_large", "That request is too big."),
            NotJson => (415, "not_json", "Send that as application/json."),
            TooManyRequests(_) => (429, "too_many_requests", "Too many tries. Wait a little."),
            Internal(_) => (500, "internal", "Something went wrong on our side."),
        };
        (StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR), code, message)
    }

    /// Writes down what broke. The other refusals are nobody's fault.
    pub fn log(&self) {
        if let Refusal::Internal(what) = self {
            log(what);
        }
    }
}

/// Not `eprintln!`: that panics once nobody reads the log any more.
pub fn log(what: impl Display) {
    let _ = writeln!(stderr(), "auth: {what}");
}

impl IntoResponse for Refusal {
    fn into_response(self) -> Response {
        self.log();
        let (status, code, message) = self.parts();
        let mut answer = (status, Json(json!({ "error": { "code": code, "message": message } }))).into_response();
        if let Refusal::TooManyRequests(seconds) = self {
            answer.headers_mut().insert(RETRY_AFTER, HeaderValue::from(seconds.max(1)));
        }
        answer
    }
}

impl From<sqlx::Error> for Refusal {
    fn from(error: sqlx::Error) -> Self {
        Refusal::Internal(format!("database: {error}"))
    }
}
