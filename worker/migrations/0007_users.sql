-- Per-user accounts.
--
-- Replaces a single shared OWNER_TOKEN, which could not be revoked for one
-- person and attributed every action to "the owner". A person in the staff
-- directory can now have an office login as well as a crew link: the crew link
-- is for the field and shows one person their own jobs; this is for the
-- paperwork side.
--
-- Tokens are stored as a SHA-256 hash and never in the clear, so a copy of this
-- database — which in on-device mode is a file the owner can email themselves —
-- is not a set of working credentials.

DROP TABLE IF EXISTS users;

CREATE TABLE users (
  id           TEXT PRIMARY KEY,
  -- Optional link to the staff directory, so one person is one person whether
  -- they are being paid, assigned a task, or signing in.
  person_id    TEXT REFERENCES people(id) ON DELETE SET NULL,
  name         TEXT NOT NULL,
  role         TEXT NOT NULL CHECK (role IN ('owner','office','viewer')),
  token_hash   TEXT NOT NULL UNIQUE,
  active       INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen_at TEXT
);

-- Every authenticated request looks a token up by its hash, so this is the
-- index that matters.
CREATE INDEX idx_users_token ON users (token_hash);
CREATE INDEX idx_users_active ON users (active, name);
