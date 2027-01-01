---
title: Mail
description: Which mails go out, to whom, and what they may hold.
---

Sent after the answer, in the background. A failure is logged and never shown. Log only the mail server's code, such as 550: its words often repeat the address. **At most 5 connections to the mail server at once**; other mails wait their turn, and their time starts when it comes. *Why: mail servers turn away someone who opens many, and those mails would be lost.* **A code from 400 to 499 means "not now", so try again**, each time on a new connection: at once, then after about 1 and 3 seconds. After that it is lost, and logged. *Why: some servers take only a number of mails per connection, or are too busy for a moment.* Any other refusal is final. **If you use connections again, one that breaks without a code gets the mail once more**, at once and on a new connection. *Why: a mail server closes a connection that waited too long, often without a word. At worst a mail comes twice, which is better than not at all.* A new connection that breaks without a code is final. Every mail has a plain text part. Build links only from `AUTH_URL`.

| Mail | To | Holds |
|---|---|---|
| Sign up | the new address | `AUTH_URL/sign-up/finish#token=…` |
| Already have an account | the known address | `AUTH_URL/sign-in`. No token. |
| Reset | the account | `AUTH_URL/reset-password/finish#token=…` |
| Confirm | an account whose [inbox nobody has shown](/spec/unconfirmed) | The same link, in words that fit: confirm this address by choosing a password. |
| Code | the address that was typed | Eight digits, as `1234 5678`. No link. |
| Invitation | the invited address | `AUTH_URL/invitation#token=…`. [Not the organization's name](/spec/organizations#invitations). |
| Change email | the new address | `AUTH_URL/change-email/finish#token=…` |
| Notice | the account, if it has a confirmed email (the old address when the email changed) | What happened: password set or changed, [signed in with a code](/spec/codes#whose-account-it-opens) where a provider opens the account too, everything taken out by a first code, email changed, a provider linked (and whether by its email) or unlinked, account deleted. No token. What to do if it wasn't them (below). |

**A notice says what really helps:** for a password or an unlink, reset the password. For a link: reset the password, sign in, then unlink it, because a reset usually leaves linked accounts in place. The notice after a reset names what it unlinked. That one, and the one about a link by email, name what else opens the account now (the second one a password too), and say how to be rid of what isn't theirs. For a changed email or a deleted account, contact whoever runs the app: a reset from the old address does nothing any more.

**Among what else opens the account, leave out a provider that is off,** or whose account there is at a server or tenant that isn't set now: the same test as for [`last_way_in`](/spec/providers). *Why: it opens nothing, and the advice would send people looking for it.*

*Why after `#`: browsers never send that part, so the token stays out of access logs and `Referer`.* Say in the mail how long the link works, and that it can be ignored if they didn't ask. Never put a name or anything else a stranger typed in a mail to someone else's address. *Why: your server would be sending their words.*

[emailfn](https://github.com/Blankeos/emailfn) previews the templates in every language here.
