-- live-safe: may be applied to a database with real data in it
--
-- The Construction Industry Scheme.
--
-- If you pay subcontractors for construction work you must deduct tax from the
-- labour element, file a return every tax month, and give each subcontractor a
-- statement of what you took. It is the heaviest recurring paperwork a small
-- builder carries and the one with the hardest deadlines.
--
-- Two design notes.
--
-- These are new tables rather than new columns on `people`, for two reasons:
-- SQLite has no `ADD COLUMN IF NOT EXISTS`, so altering `people` could not be
-- applied to a live database without a rebuild; and CIS details only describe
-- subcontractors, so they do not belong on a row that is just as often an
-- employee.
--
-- A payment stores the deduction *as it was calculated at the time*, not just
-- its inputs. A subcontractor's status changes — they register, they gain gross
-- status — and a return filed in June must still say what was actually taken in
-- May. Recomputing history from today's status would quietly rewrite it.

CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- A subcontractor's standing with HMRC.
CREATE TABLE IF NOT EXISTS subcontractor_cis (
  person_id           TEXT PRIMARY KEY REFERENCES people(id) ON DELETE CASCADE,
  -- none         not in the scheme at all (your own staff, non-construction work)
  -- gross        verified for gross payment — nothing deducted
  -- net          registered and matched — 20%
  -- unregistered not registered, or unmatched at verification — 30%
  cis_status          TEXT NOT NULL DEFAULT 'net'
                      CHECK (cis_status IN ('none','gross','net','unregistered')),
  utr                 TEXT,
  -- HMRC requires this on the statement only where the higher rate applies.
  verification_number TEXT,
  trading_name        TEXT,
  -- Decides whether their materials figure includes VAT: a registered
  -- subcontractor reclaims it, so it was never their cost.
  vat_registered      INTEGER NOT NULL DEFAULT 0 CHECK (vat_registered IN (0,1)),
  verified_on         TEXT,
  note                TEXT,
  updated_at          TEXT NOT NULL DEFAULT (datetime('now'))
);

-- What was actually paid, and what was actually deducted.
CREATE TABLE IF NOT EXISTS subcontractor_payments (
  id          TEXT PRIMARY KEY,
  person_id   TEXT NOT NULL REFERENCES people(id) ON DELETE RESTRICT,
  job_id      TEXT REFERENCES jobs(id) ON DELETE SET NULL,
  -- The tax month is decided by the date the money moved, not the invoice date.
  paid_on     TEXT NOT NULL,
  invoice_ref TEXT,

  status      TEXT NOT NULL CHECK (status IN ('none','gross','net','unregistered')),
  rate        REAL NOT NULL CHECK (rate >= 0 AND rate <= 1),

  gross       REAL NOT NULL CHECK (gross >= 0),        -- invoice total, excluding VAT
  materials   REAL NOT NULL DEFAULT 0 CHECK (materials >= 0),
  citb_levy   REAL NOT NULL DEFAULT 0 CHECK (citb_levy >= 0),
  vat         REAL NOT NULL DEFAULT 0 CHECK (vat >= 0),
  liable      REAL NOT NULL CHECK (liable >= 0),       -- the labour element
  deduction   REAL NOT NULL CHECK (deduction >= 0),
  net_paid    REAL NOT NULL,

  -- HMRC expects evidence that the subcontractor paid for the materials, and
  -- an estimate where there is none. Which it was is part of the record.
  materials_evidence TEXT CHECK (materials_evidence IN ('receipts','estimated','none')),
  note        TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Returns and statements are always "this person, this tax month", so paid_on
-- leads both indexes.
CREATE INDEX IF NOT EXISTS idx_sub_payments_period ON subcontractor_payments (paid_on);
CREATE INDEX IF NOT EXISTS idx_sub_payments_person ON subcontractor_payments (person_id, paid_on);
CREATE INDEX IF NOT EXISTS idx_sub_payments_job ON subcontractor_payments (job_id);
