-- Authism, level 1: sign-in. SQLite. Turn foreign keys on for every connection: PRAGMA foreign_keys = ON;
-- All times are whole unix seconds (UTC): no time zones to get wrong.

CREATE TABLE auth_user (
  id            TEXT   PRIMARY KEY,
  email         TEXT   UNIQUE,               -- normalised (references/passwords.md), or NULL when nobody proved one
  email_confirmed_at INTEGER,                -- when it was proven, or NULL when it never was
  from_mail     INTEGER NOT NULL DEFAULT 0, -- 1 once a mailed link made the account, or took it back
  auto_link     INTEGER NOT NULL DEFAULT 1, -- 0 once a provider was taken out: none may link itself any more
  name          TEXT,                        -- typed by the person or a provider: escape it
  picture       TEXT,                        -- an https address, from a provider
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);

-- What signs a user in: a password, or an account at a provider. One of each at most.
CREATE TABLE auth_account (
  provider         TEXT   NOT NULL,          -- 'password', or its name in data/providers.json
  provider_user_id TEXT   NOT NULL,          -- permanent there, such as Google's sub. For a password: the user's own id
  user_id          TEXT   NOT NULL REFERENCES auth_user (id) ON DELETE CASCADE,
  password_hash    TEXT,                     -- Argon2id, only for a password
  created_at       INTEGER NOT NULL,
  PRIMARY KEY (provider, provider_user_id),
  UNIQUE (user_id, provider),
  CHECK ((provider = 'password') = (password_hash IS NOT NULL)),
  CHECK (provider <> 'password' OR provider_user_id = user_id)
);

CREATE TABLE auth_session (
  id               TEXT   PRIMARY KEY,       -- safe to show: names a session, never opens it
  token_hash       TEXT   NOT NULL UNIQUE,
  user_id          TEXT   NOT NULL REFERENCES auth_user (id) ON DELETE CASCADE,
  created_at       INTEGER NOT NULL,
  last_used_at     INTEGER NOT NULL,
  expires_at       INTEGER NOT NULL,
  ip               TEXT,
  user_agent       TEXT,
  provider         TEXT                      -- the provider that opened it, or NULL when a password, a link or a code did
);
CREATE INDEX auth_session_user ON auth_session (user_id);
CREATE INDEX auth_session_expires ON auth_session (expires_at);

-- Links and codes sent by email.
CREATE TABLE auth_token (
  token_hash TEXT   PRIMARY KEY,
  purpose    TEXT   NOT NULL,                -- 'sign_up', 'reset_password', 'change_email' or 'sign_in' (a code)
  email      TEXT   NOT NULL,                -- where it was sent
  user_id    TEXT   REFERENCES auth_user (id) ON DELETE SET NULL, -- NULL for 'sign_up' and 'sign_in'. A link outlives a deleted account: references/unconfirmed.md
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX auth_token_user ON auth_token (user_id);
CREATE INDEX auth_token_expires ON auth_token (expires_at);

-- Browsers that are at a provider right now.
CREATE TABLE auth_flow (
  state_hash   TEXT   PRIMARY KEY,
  browser_hash TEXT   NOT NULL,              -- the cookie of the browser that started it
  provider     TEXT   NOT NULL,
  verifier     TEXT   NOT NULL,              -- PKCE
  nonce        TEXT   NOT NULL,
  return_to    TEXT   NOT NULL,
  user_id      TEXT   REFERENCES auth_user (id) ON DELETE CASCADE,  -- who is linking, or NULL
  expires_at   INTEGER NOT NULL
);
CREATE INDEX auth_flow_expires ON auth_flow (expires_at);

-- Attempts, counted per key in fixed windows.
CREATE TABLE auth_limit (
  key       TEXT   PRIMARY KEY,
  count     INTEGER NOT NULL,
  resets_at INTEGER NOT NULL
);
CREATE INDEX auth_limit_resets ON auth_limit (resets_at);
