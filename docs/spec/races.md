---
title: Races
description: What to do when two requests come at the same moment.
---

- **Using a token or flow up** is one `DELETE … WHERE … AND expires_at > now RETURNING …`. No row back: it was used, or it expired.
- **Every transaction that makes or ends a user's sessions, or changes their password, email, providers or organizations, starts by updating that user's row.** That makes them wait for each other. Ending the session that a sign-in replaces, which may be another user's, is one `DELETE` after it.
- **A change made by someone signed in** checks, after that update, that the cookie of this request still opens their session: the row is there **and has the same `token_hash`**. No: `401 signed_out`. The row alone says too little, because an unlink keeps the session and changes its token. Setting off to link a provider is one of these too: without it, an account deleted at that moment is an error of yours instead of `signed_out`. This goes for every such change, ending sessions too, for the `change_email` link that is made after the answer (signed out by then: no link, no mail), and for the hourly renewal: it updates the row only `WHERE token_hash = …`, and no row back means signed out, with no cookie. *Otherwise it would send the old cookie back in place of the new one, and answer as if it still worked.*
- **Signing in with a provider** finds the provider's row in `auth_account`, updates its user's row, and then looks whether it still belongs to that user. No: `sign_in_failed`. Otherwise someone whose link was just removed, by an unlink or a reset, could still come in behind it.
- **Linking by email, and a reset,** put their conditions in the `UPDATE` that takes the user's row: the email, `email_confirmed_at` and `auto_link`, or the address and `from_mail`. No row: they don't apply. Found with a `SELECT` first, the account may have another email by then. A reset reads `auth_session.provider` after that update too: the provider may have been unlinked a moment ago.
- **Sign-in** updates the user's row, and makes its session only if the `password_hash` is still the one it verified (`UPDATE auth_account SET password_hash = … WHERE user_id = … AND provider = 'password' AND password_hash = …`, no row: read the user again, verify once more, and only then `invalid_credentials`). Without the second look, two correct sign-ins at once on an old hash refuse one of them. Without the check, a sign-in with the old password could slip in just after a reset.
- **Finishing a sign-up, or a code,** creates the user before it touches a token. The unique email then makes two links for one address wait for each other; the other way round, each holds the row the other needs, and PostgreSQL ends one with a deadlock.
- **[Organizations](/spec/organizations#at-the-same-moment)** come after the user: first the user's row, then the organization's.
- **An app's code** is used after updating its user's row, in the transaction that makes the session.
- **A mail with a link** updates its user's row before it makes the link. No row: the account was deleted a moment ago. The mail still goes, with `user_id` `NULL`, as if the link had been made just before. *Why: whoever is in the account could otherwise [stop the owner's link](/spec/unconfirmed#what-proves-it) by deleting it in time.*
- **Unlink** counts what is left inside the transaction.
- Two people creating the same email or `auth_account` row at once: the unique key decides, and the loser gets the ordinary answer (`email_taken`, `account_exists`), never a 500.
- **Two first visits of one person at once**, such as a double click: when the answer would be `account_exists`, look once more whether the provider's account is known by now. If it is, sign it in like any other.
- **What comes after the transaction can't undo it.** When clearing a limit or ending the replaced session fails, log it and answer as usual: the change is saved.
- **A browser that hangs up** changes nothing about this: a change that began is finished, with its mail.
- **A server that is told to stop** answers the requests it has and sends the mails that wait, for 10 seconds at most each.
- **On SQLite, begin every transaction with `BEGIN IMMEDIATE`.** *One that reads first and then writes is otherwise refused at once when someone else wrote in between, however long you are ready to wait.*
- **The hourly clean-up** can meet a reset at the same user's expired rows. PostgreSQL might then end one of the two as a deadlock. Nothing is lost: try again.
- Hash passwords before the transaction, not inside it. ◦
