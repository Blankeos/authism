-- Authism, level 2: organizations. SQLite. Run it after 1-sign-in.sql: it only adds tables.

CREATE TABLE auth_organization (
  id         TEXT   PRIMARY KEY,
  name       TEXT   NOT NULL,                -- typed by a person: escape it
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE auth_member (
  organization_id TEXT   NOT NULL REFERENCES auth_organization (id) ON DELETE CASCADE,
  user_id         TEXT   NOT NULL REFERENCES auth_user (id) ON DELETE CASCADE,
  role            TEXT   NOT NULL CHECK (role IN ('owner', 'admin', 'member')),
  created_at      INTEGER NOT NULL,
  PRIMARY KEY (organization_id, user_id)
);
CREATE INDEX auth_member_user ON auth_member (user_id);

-- Waiting to be accepted. Gone once it was.
CREATE TABLE auth_invitation (
  id              TEXT   PRIMARY KEY,        -- safe to show: names an invitation, never opens it
  token_hash      TEXT   NOT NULL UNIQUE,
  organization_id TEXT   NOT NULL REFERENCES auth_organization (id) ON DELETE CASCADE,
  email           TEXT   NOT NULL,           -- where the link was sent, and who may accept it
  role            TEXT   NOT NULL CHECK (role IN ('owner', 'admin', 'member')),
  invited_by      TEXT   NOT NULL REFERENCES auth_user (id) ON DELETE CASCADE,
  created_at      INTEGER NOT NULL,
  expires_at      INTEGER NOT NULL,
  UNIQUE (organization_id, email)
);
CREATE INDEX auth_invitation_inviter ON auth_invitation (invited_by);
CREATE INDEX auth_invitation_expires ON auth_invitation (expires_at);
