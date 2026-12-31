---
title: The beliefs
description: The thirteen rules every version holds to, and never breaks.
---

What every version of Authism holds to, whatever the language. The [tests](/testing) try to catch you breaking them. [The spec](/spec) has the exact details.

1. **Sessions live in your database.** Signing out, or being signed out, works at once. A cookie holds a random secret and nothing else.
2. **The database never holds a usable secret.** Tokens are stored as SHA-256 hashes, passwords as Argon2id. A stolen backup signs nobody in.
3. **No account without proof.** An account exists only once an inbox or an account at a provider is proven. It has an email only once the inbox proved it, or a provider whose word is good enough. Any other address is never stored, so nobody can register your email and wait for you. You may switch this off for an early version; then an unproven address is marked as such, never opens or joins anything, and loses to whoever proves the inbox.
4. **An email links only when both sides are proven.** Accounts at a provider are recognised by their permanent id. The first time, one opens an account with the same email only if that account's address is proven, and the provider's word for it is good enough. Otherwise you sign in first, then link. The owner gets a mail either way, whoever proves the inbox can take the account back, and you can switch it off.
5. **A secret works once, for one thing, for a short time.** Two requests with the same link at the same moment: one wins.
6. **Strangers learn nothing.** Sign-in, sign-up and reset give the same answer, just as fast, whether or not the account exists. (Two exceptions: with confirmation off, sign-up does tell. And someone who comes from a provider with an address it doesn't prove learns that the address has an account.)
7. **The browser that starts a sign-in finishes it.** A callback link someone else made cannot sign you in as them.
8. **Only your own pages can act.** Requests sent from other sites are refused, even with the right cookie.
9. **Opening a link changes nothing.** Mail scanners open every link. Something happens only when a person presses the button.
10. **Guessing runs out.** Attempts are counted in the database before the password is checked, by account and by address. Common passwords are refused from the start.
11. **Big changes need a fresh sign-in.** Password, email, linked accounts and deletion ask you to sign in again first. A new password or email ends your other sessions.
12. **Your settings decide the addresses.** Links, callbacks and redirects are never built from what a request claims.
13. **Refuse rather than guess.** Half a setting stops the server from starting, and says which one.
