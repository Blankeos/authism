---
title: Database Schema
description: The tables of each level, ready to run on PostgreSQL and SQLite, and the rules they keep.
---

Two levels, as files you run. A level only adds tables, so moving up is one more file and changes nothing that is there.

| Level | What it is for | PostgreSQL | SQLite |
|---|---|---|---|
| **1. Sign-in** | Enough for most apps: users, passwords, providers, codes, sessions | [`1-sign-in.sql`](https://github.com/Blankeos/authism/blob/main/schema/postgres/1-sign-in.sql) | [`1-sign-in.sql`](https://github.com/Blankeos/authism/blob/main/schema/sqlite/1-sign-in.sql) |
| **2. Organizations** | People who share something: members, roles, invitations | [`2-organizations.sql`](https://github.com/Blankeos/authism/blob/main/schema/postgres/2-organizations.sql) | [`2-organizations.sql`](https://github.com/Blankeos/authism/blob/main/schema/sqlite/2-organizations.sql) |

Same names, columns and meaning in every language. Your own columns go in your own tables, keyed by `auth_user.id` or `auth_organization.id`. A new level is made only for a feature that needs tables of its own. Passkeys and two-step sign-in would be such additions later. Neither is there now.

## Level 1: sign-in

| Table | One row is |
|---|---|
| `auth_user` | A person: their email, name and picture. Nothing here signs anyone in. |
| `auth_account` | One way in: a password, or an account at a provider. |
| `auth_session` | A browser that is signed in. |
| `auth_token` | A link or a code that was mailed, or a code for [a phone app](/spec/apps). |
| `auth_flow` | A browser that is at a provider right now. |
| `auth_limit` | A count of attempts. |

**A password is an account like any other.** Its `provider` is `password`, its `provider_user_id` is the user's own id, so another email doesn't touch it, and it alone has a `password_hash`. The database refuses a password without a hash, a provider with one, and a second password for the same user. No provider may ever be called `password`, `code` or `token`.

- `auth_user.email` is unique, and `NULL` for someone whose provider proved none. An account always has an email or an `auth_account` row. One that only ever used codes has just the email.
- `auth_token.user_id` becomes `NULL` when the user is deleted. *Why the link stays: [someone may delete the account to kill it](/spec/unconfirmed#what-proves-it).*

## Level 2: organizations

On with `AUTH_ORGANIZATIONS=on`, once the file has run. What the roles may do is in [Organizations](/spec/organizations).

| Table | One row is |
|---|---|
| `auth_organization` | An organization and its name. |
| `auth_member` | A user in it, with a role: `owner`, `admin` or `member`. |
| `auth_invitation` | An invitation that waits. Accepting it deletes the row. |

No table says which organization is open: [the request does](/spec/organizations#which-one).

## Coming from `auth_identity`

The first version had a table `auth_identity`, and kept the `password_hash` in `auth_user`. Try this on a copy of your database first. Then stop the app, make a backup, and run all of it in one transaction. Start with `auth_account`, as the file makes it. Then:

```sql
INSERT INTO auth_account (provider, provider_user_id, user_id, created_at)
  SELECT provider, provider_user_id, user_id, created_at FROM auth_identity;
INSERT INTO auth_account (provider, provider_user_id, user_id, password_hash, created_at)
  SELECT 'password', id, id, password_hash, created_at FROM auth_user WHERE password_hash IS NOT NULL;
DROP TABLE auth_identity;
ALTER TABLE auth_user DROP COLUMN password_hash;
DELETE FROM auth_session;
ALTER TABLE auth_session ADD COLUMN provider TEXT;
DROP TABLE auth_token;
DROP TABLE auth_flow;
```

Then make `auth_token` and `auth_flow` as the file does, with their indexes.

**GitLab, Microsoft, Cognito and your own OpenID Connect server** need one more step, in the same transaction. Their ids now [start with the server or tenant](/spec/provider-data), because an id is unique only there. Without this step these people are not recognised. Run the lines of the providers you have:

```sql
-- GitLab: your GITLAB_DOMAIN, or gitlab.com when you never set it.
UPDATE auth_account SET provider_user_id = 'gitlab.com:' || provider_user_id WHERE provider = 'gitlab';
-- Your COGNITO_ISSUER and OIDC_ISSUER, exactly as they are set, but with %3A for every ":" in them.
UPDATE auth_account SET provider_user_id = 'https%3A//cognito.example.com/pool:' || replace(replace(provider_user_id, '%', '%25'), ':', '%3A') WHERE provider = 'cognito';
UPDATE auth_account SET provider_user_id = 'https%3A//id.example.com:' || replace(replace(provider_user_id, '%', '%25'), ':', '%3A') WHERE provider = 'oidc';
-- Microsoft, when MICROSOFT_TENANT is the id of one tenant.
UPDATE auth_account SET provider_user_id = '00000000-0000-0000-0000-000000000000:' || provider_user_id WHERE provider = 'microsoft';
-- Microsoft otherwise: nobody wrote down which tenant they came from.
DELETE FROM auth_account WHERE provider = 'microsoft';
```

After that last line, people who used Microsoft are linked again at their next visit if Microsoft proves their email and `auto_link` is 1. Others are told `account_exists`: they come in with a password reset, and link Microsoft again. An account without an email has neither way, so look for those before you start, and ask these people to add an email first:

```sql
SELECT id, name FROM auth_user WHERE email IS NULL AND id IN (SELECT user_id FROM auth_identity WHERE provider = 'microsoft');
```

Register the new callback address at every provider before you start the new code: it was `AUTH_URL/auth/:provider/callback`, and is `AUTH_URL/auth/sign-in/:provider/callback` now. Your pages need the [new paths](/spec/endpoints) too.

What people notice:

- **Everyone signs in once more.** *Why: the old sessions don't say what opened them, which a reset now looks at, and some may have been left open by rules that are stricter now.*
- **Passwords keep working**, and so do linked providers, confirmed emails and accounts.
- **Links that were mailed stop working.** People ask for new ones.

## In every table

- Times are whole unix seconds. *Why: a timestamp without a time zone reads back hours off on a server outside UTC, and sessions end early or late.*
- Ids are 128 random bits or more, in lower-case letters and digits. They are names, not secrets.
- Expired rows are deleted at the start and at least once an hour. ◦ Expiry is always checked when reading, never left to the cleanup.
- Secrets are kept as [hashes](/spec/secrets) only.
