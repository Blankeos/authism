//! The mails, and sending them. Always after the answer, so nobody can tell from it who has an account.

use std::{future::Future, sync::PoisonError, time::Duration};

use lettre::{
    Address, AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor,
    address::Envelope,
    message::{Mailbox, MultiPart},
    transport::smtp::authentication::Credentials,
};
use tokio::time::timeout;

use super::{
    Auth,
    db::{self, User},
    limits,
    links::{self, Purpose},
    refusal::{self, Refusal},
    settings::{self, SmtpTls},
};

pub enum Mailer {
    Terminal,
    Smtp(Box<Smtp>),
}

pub struct Smtp {
    transport: AsyncSmtpTransport<Tokio1Executor>,
    from: Mailbox,
}

struct Mail {
    subject: String,
    text: String,
}

impl Mailer {
    pub fn new(settings: &settings::Mail) -> Result<Self, String> {
        let smtp = match settings {
            settings::Mail::Terminal => return Ok(Mailer::Terminal),
            settings::Mail::Smtp(smtp) => smtp,
        };
        let from = smtp.from.parse().map_err(|_| "SMTP_FROM must be an address, or Name <address>")?;
        let builder = match smtp.tls {
            SmtpTls::StartTls => AsyncSmtpTransport::<Tokio1Executor>::starttls_relay(&smtp.host),
            SmtpTls::Tls => AsyncSmtpTransport::<Tokio1Executor>::relay(&smtp.host),
            SmtpTls::None => Ok(AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(&smtp.host)),
        };
        let mut builder = builder.map_err(|error| format!("SMTP_HOST can't be used: {error}"))?.port(smtp.port);
        if let Some((user, password)) = &smtp.login {
            builder = builder.credentials(Credentials::new(user.clone(), password.clone()));
        }
        Ok(Mailer::Smtp(Box::new(Smtp { transport: builder.build(), from })))
    }

    async fn send(&self, to: &str, mail: Mail) -> Result<(), String> {
        match self {
            Mailer::Terminal => {
                println!("\nTo: {to}\nSubject: {}\n\n{}\n", mail.subject, mail.text);
                Ok(())
            }
            Mailer::Smtp(smtp) => {
                let (name, domain) = to.split_once('@').ok_or("not an address")?;
                // Our rules let more in than lettre's, like two dots in a row, and leave nothing a mail
                // server could misread. The envelope is given, or lettre would check the address again.
                let to = Address::new_dangerous(name, domain);
                let envelope = Envelope::new(Some(smtp.from.email.clone()), vec![to.clone()]);
                let message = Message::builder()
                    .from(smtp.from.clone())
                    .to(Mailbox::new(None, to))
                    .envelope(envelope.map_err(|error| error.to_string())?)
                    .subject(mail.subject)
                    .multipart(MultiPart::alternative_plain_html(mail.text.clone(), html(&mail.text)))
                    .map_err(|error| error.to_string())?;
                let sent = smtp.transport.send(message).await;
                // Only the number: a mail server's words often repeat the address, and could repeat a link.
                sent.map(|_| ()).map_err(|error| match error.status() {
                    Some(code) => format!("the mail server said {code}"),
                    None if error.is_response() => "the mail server's answer can't be read".into(),
                    None => error.to_string(),
                })
            }
        }
    }
}

/// What happened to an account, for the one who owns it.
pub enum News {
    /// With the names of the providers that can still sign in, and of those that were taken out.
    PasswordReset {
        linked: Vec<String>,
        unlinked: Vec<String>,
    },
    PasswordChanged,
    EmailChanged,
    Linked(String),
    /// By itself, because it proved the same email. With what else is linked.
    LinkedByEmail {
        provider: String,
        others: Vec<String>,
    },
    Unlinked(String),
    Deleted,
}

impl Auth {
    /// Answers a request to sign up: a link for a new address, and a hint for one we know.
    pub fn mail_sign_up(&self, email: String) {
        let auth = self.clone();
        self.later("sign-up mail", async move {
            match db::user_by_email(auth.db.pool(), &email).await? {
                Some(user) if user.is_unproven() && auth.settings.confirm_email => {
                    // Counted as a reset, and quietly nothing when those are used up.
                    limits::count_mail_to(auth.db.pool(), Purpose::ResetPassword, &email).await?;
                    auth.send_confirm(&email, &user.id).await
                }
                Some(_) => auth.send(&email, already_have_one(&auth)).await,
                None => {
                    let token = links::create(auth.db.pool(), Purpose::SignUp, &email, None).await?;
                    let url = auth.link("/sign-up/finish", &token);
                    auth.send(
                        &email,
                        Mail {
                            subject: format!("Finish signing up for {}", auth.site()),
                            text: format!(
                                "Open this link to choose a password and finish signing up:\n\n{url}\n\n\
                             It works for 24 hours, once.\n\n\
                             If you didn't ask for this, you can ignore it: there is no account until the link is used."
                            ),
                        },
                    )
                    .await
                }
            }
        });
    }

    pub fn mail_reset(&self, email: String) {
        let auth = self.clone();
        self.later("reset mail", async move {
            let Some(user) = db::user_by_email(auth.db.pool(), &email).await? else { return Ok(()) };
            let token = links::create(auth.db.pool(), Purpose::ResetPassword, &email, Some(&user.id)).await?;
            let url = auth.link("/reset-password/finish", &token);
            auth.send(
                &email,
                Mail {
                    subject: format!("Choose a new password for {}", auth.site()),
                    text: format!(
                        "Open this link to choose a new password:\n\n{url}\n\n\
                     It works for 1 hour, once.\n\n\
                     If you didn't ask for this, you can ignore it: your password stays as it is."
                    ),
                },
            )
            .await
        });
    }

    /// For an account from before confirmation was on. It opens a reset, so whoever holds the inbox
    /// chooses the password, not whoever typed the address first.
    pub async fn mail_confirm(&self, address: &str, email: &str, user_id: String) {
        if let Err(full) = limits::count_mail(self.db.pool(), address, Purpose::ResetPassword, email).await {
            return full.log();
        }
        let (auth, email) = (self.clone(), email.to_owned());
        self.later("confirm mail", async move { auth.send_confirm(&email, &user_id).await });
    }

    pub fn mail_change_email(&self, email: String, user_id: String) {
        let auth = self.clone();
        self.later("change-email mail", async move {
            if db::user_by_email(auth.db.pool(), &email).await?.is_some() {
                return auth.send(&email, already_have_one(&auth)).await;
            }
            let token = links::create(auth.db.pool(), Purpose::ChangeEmail, &email, Some(&user_id)).await?;
            let url = auth.link("/change-email/finish", &token);
            auth.send(&email, Mail {
                subject: format!("Confirm your new email for {}", auth.site()),
                text: format!(
                    "Open this link, in the browser where you are signed in, to use this address from now on:\n\n{url}\n\n\
                     It works for 1 hour, once.\n\n\
                     If you didn't ask for this, you can ignore it: nothing changes."
                ),
            })
            .await
        });
    }

    /// Tells the owner. An address nobody has proven gets nothing: it may be a stranger's.
    pub fn notify(&self, user: &User, news: News) {
        let Some(email) = user.email.clone().filter(|_| user.email_confirmed_at.is_some() && self.mailer.is_some())
        else {
            return;
        };
        let (auth, mail) = (self.clone(), notice(self, news));
        self.later("notice", async move { auth.send(&email, mail).await });
    }

    async fn send_confirm(&self, email: &str, user_id: &str) -> Result<(), Refusal> {
        let token = links::create(self.db.pool(), Purpose::ResetPassword, email, Some(user_id)).await?;
        let url = self.link("/reset-password/finish", &token);
        self.send(
            email,
            Mail {
                subject: format!("Confirm your email for {}", self.site()),
                text: format!(
                    "There is an account with this address, and nobody has confirmed it yet.\n\n\
                 Open this link to confirm that it is yours by choosing a password:\n\n{url}\n\n\
                 It works for 1 hour, once. Everyone who is signed in to the account now is signed out then.\n\n\
                 If you don't know about this, you can ignore it."
                ),
            },
        )
        .await
    }

    async fn send(&self, to: &str, mail: Mail) -> Result<(), Refusal> {
        match &self.mailer {
            Some(mailer) => mailer.send(to, mail).await.map_err(Refusal::Internal),
            None => Ok(()),
        }
    }

    /// Runs after the answer. Nobody waits for it, and a failure only goes to the log.
    fn later(&self, what: &'static str, work: impl Future<Output = Result<(), Refusal>> + Send + 'static) {
        let mut jobs = self.jobs.lock().unwrap_or_else(PoisonError::into_inner);
        while jobs.try_join_next().is_some() {}
        jobs.spawn(async move {
            if let Err(Refusal::Internal(why)) = work.await {
                refusal::log(format_args!("{what} not sent: {why}"));
            }
        });
    }

    /// Waits for the mails that were promised, but not for ever. For just before the program ends.
    #[allow(dead_code)]
    pub async fn finish(&self) {
        let mut jobs = std::mem::take(&mut *self.jobs.lock().unwrap_or_else(PoisonError::into_inner));
        let _ = timeout(Duration::from_secs(10), async { while jobs.join_next().await.is_some() {} }).await;
    }

    /// The token goes after `#`: browsers never send that part, so it stays out of access logs.
    fn link(&self, path: &str, token: &str) -> String {
        format!("{}{path}#token={token}", self.settings.url)
    }

    fn site(&self) -> &str {
        self.settings.url.split_once("://").map_or("", |(_, host)| host)
    }
}

/// The same words with real links. An address on a line of its own becomes the button.
fn html(text: &str) -> String {
    let escape = |text: &str| text.replace('&', "&amp;").replace('<', "&lt;").replace('"', "&quot;");
    let link = |url: &str, style: &str, label: &str| format!(r#"<a href="{}"{style}>{label}</a>"#, escape(url));
    let is_url = |word: &str| word.starts_with("https://") || word.starts_with("http://");
    let button = r#" style="display:inline-block;padding:10px 16px;border-radius:6px;background:#1a1a1a;color:#ffffff;text-decoration:none""#;
    let paragraphs = text.split("\n\n").map(|paragraph| {
        let inside = if is_url(paragraph) && !paragraph.contains(' ') {
            link(paragraph, button, "Open the link")
        } else {
            let words = paragraph
                .split(' ')
                .map(|word| if is_url(word) { link(word, "", &escape(word)) } else { escape(word) });
            words.collect::<Vec<_>>().join(" ")
        };
        format!("<p>{inside}</p>\n")
    });
    format!(
        "<!doctype html>\n<html lang=\"en\">\n<body style=\"margin:0;padding:32px 16px;background:#ffffff;color:#1a1a1a;\
         font:16px/1.5 system-ui,-apple-system,'Segoe UI',sans-serif\">\n\
         <div style=\"max-width:480px;margin:0 auto\">\n{}</div>\n</body>\n</html>\n",
        paragraphs.collect::<String>()
    )
}

fn already_have_one(auth: &Auth) -> Mail {
    let url = &auth.settings.url;
    Mail {
        subject: format!("You already have an account at {}", auth.site()),
        text: format!(
            "Someone, probably you, wanted to use this address at {}. It already has an account.\n\n\
             Sign in here: {url}/sign-in\n\n\
             If that wasn't you, you can ignore this.",
            auth.site()
        ),
    }
}

/// Says what helps, not just what happened: a reset is no use to someone whose address was changed.
fn notice(auth: &Auth, news: News) -> Mail {
    let site = auth.site();
    let reset = format!("{}/reset-password", auth.settings.url);
    let ask = format!("If that wasn't you, contact whoever runs {site} right away.");
    let reset_first = format!("If that wasn't you, reset your password: {reset}");
    let unlink_too = |provider: &str| {
        format!(
            "If that wasn't you: reset your password, sign in, and then unlink {provider} in your settings. \
             A reset alone usually leaves it linked.\n\n{reset}"
        )
    };
    let still_open = |others: &[String]| match others {
        [] => String::new(),
        others => {
            let names = others.join(" and ");
            format!("\n\n{names} can still open this account. If you don't know that link, sign in and unlink it.")
        }
    };
    let (what, help) = match news {
        News::PasswordReset { linked, unlinked } => {
            let labels = |names: Vec<String>| names.iter().map(|name| auth.settings.label(name)).collect::<Vec<_>>();
            let (linked, unlinked) = (labels(linked), labels(unlinked));
            let gone =
                if unlinked.is_empty() { String::new() } else { format!(", and {} unlinked", unlinked.join(" and ")) };
            (
                format!("Your password was set with a link from your inbox{gone}. Everyone was signed out."),
                format!(
                    "If that wasn't you, someone can read your mail. Secure your inbox, then choose a new password: \
                     {reset}{}",
                    still_open(&linked)
                ),
            )
        }
        News::PasswordChanged => {
            ("The password of your account was changed. Everyone else was signed out.".to_owned(), reset_first)
        }
        News::EmailChanged => ("The email of your account was changed to another address.".to_owned(), ask),
        News::Linked(provider) => {
            (format!("{provider} was linked to your account, and can sign in to it now."), unlink_too(&provider))
        }
        News::LinkedByEmail { provider, others } => (
            format!("{provider} was linked to your account, because it has the same email. It can sign in now."),
            unlink_too(&provider) + &still_open(&others),
        ),
        News::Unlinked(provider) => {
            (format!("{provider} was unlinked from your account, and can't sign in to it any more."), reset_first)
        }
        News::Deleted => ("Your account was deleted.".to_owned(), ask),
    };
    Mail { subject: format!("About your account at {site}"), text: format!("{what}\n\n{help}") }
}
