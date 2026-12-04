-- live-safe: may be applied to a database with real data in it
--
-- Passwords and sessions.
--
-- Until now a login was a 26-character key you pasted. That is a credential,
-- not a login: nobody can remember one, so it gets sent over WhatsApp and
-- shared between two people who were each meant to have their own.
--
-- The expensive part of password hashing happens in the browser — see
-- worker/src/password.js for why, and what that does and does not buy. What is
-- stored here is one SHA-256 of the proof the browser derived, so this table is
-- not a set of working credentials even if the whole database walks out of the
-- door.
--
-- These are separate tables rather than columns on `users` because SQLite has
-- no `ADD COLUMN IF NOT EXISTS`, and a migration that cannot be applied to a
-- live database is no use to anyone who has already deployed.

CREATE TABLE IF NOT EXISTS user_passwords (
  user_id        TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  -- Lowercased on the way in, so "Ellie" and "ellie" are one person.
  username       TEXT NOT NULL UNIQUE,
  -- Per user, so two people with the same password do not share a hash.
  salt           TEXT NOT NULL,
  -- SHA-256 of the proof. Never the password, never the proof.
  proof_hash     TEXT NOT NULL,
  -- The parameters the proof was derived under, e.g.
  -- "PBKDF2-SHA-256-600000-32". Verification uses the ones the password was
  -- set with, so raising them later does not lock everybody out.
  kdf            TEXT NOT NULL,
  -- Set when the owner issues a password. Cleared once they choose their own,
  -- so a password that was spoken aloud does not stay in use.
  must_change    INTEGER NOT NULL DEFAULT 0 CHECK (must_change IN (0,1)),
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until   TEXT,
  changed_at     TEXT NOT NULL DEFAULT (datetime('now')),
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_user_passwords_username ON user_passwords (username);

-- A signed-in device.
--
-- Sessions expire, which a pasted key never did: a phone left in a cab stops
-- being a way in by itself, without the owner having to notice and revoke.
CREATE TABLE IF NOT EXISTS sessions (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- Same reasoning as everywhere else here: the token is shown once, and only
  -- its hash is kept, so the table cannot be used to sign in as anybody.
  token_hash   TEXT NOT NULL UNIQUE,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at   TEXT NOT NULL,
  last_seen_at TEXT,
  -- Roughly where from, for the owner's "signed in on" list. Not an audit log.
  user_agent   TEXT
);

CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions (token_hash);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id, expires_at);
