-- live-safe: may be applied to a database with real data in it
--
-- VAT, and the domestic reverse charge.
--
-- Since March 2021 most construction work billed to another building business
-- is reverse-charged: you show the VAT but do not charge it, and your customer
-- pays it to HMRC. The decision has five inputs and the wrong answer is
-- expensive in both directions, so the inputs are recorded alongside the
-- answer — an invoice has to be able to say why it was treated as it was, in
-- two years, to somebody who was not there.
--
-- A side table rather than columns on `invoices`, for the usual reason: SQLite
-- has no ADD COLUMN IF NOT EXISTS, and a migration that cannot be applied to a
-- live database is no use to anyone who has already deployed.
--
-- Note what `invoices.amount` means, because this does not change it:
-- it is what the customer owes *you*. For a normal invoice that is the gross.
-- Under the reverse charge the customer settles the VAT with HMRC directly, so
-- it is the net — and chasing them for the gross would be chasing money they
-- do not owe. Keeping `amount` as "what is owed" is what keeps the cash
-- screen honest without it having to know anything about VAT.

CREATE TABLE IF NOT EXISTS invoice_vat (
  invoice_id  TEXT PRIMARY KEY REFERENCES invoices(id) ON DELETE CASCADE,

  net         REAL NOT NULL CHECK (net >= 0),
  rate_key    TEXT NOT NULL CHECK (rate_key IN ('standard','reduced','zero','exempt')),
  rate        REAL NOT NULL CHECK (rate >= 0 AND rate <= 1),
  vat         REAL NOT NULL CHECK (vat >= 0),
  gross       REAL NOT NULL CHECK (gross >= 0),

  -- none          we are not VAT registered
  -- normal        VAT charged in the usual way
  -- reverse_charge shown but not charged; the customer accounts for it
  treatment   TEXT NOT NULL CHECK (treatment IN ('none','normal','reverse_charge')),

  -- The inputs the decision was made from, kept so it can be re-read later.
  customer_vat_registered INTEGER NOT NULL DEFAULT 0 CHECK (customer_vat_registered IN (0,1)),
  customer_cis_registered INTEGER NOT NULL DEFAULT 0 CHECK (customer_cis_registered IN (0,1)),
  customer_vat_number     TEXT,
  -- Why the reverse charge did not apply, when it otherwise would have:
  -- end_user, intermediary, not_vat_registered, not_cis, disregard_5pct.
  not_reverse_charge_reason TEXT,

  -- The sentence shown on the screen and kept with the invoice.
  because     TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_invoice_vat_treatment ON invoice_vat (treatment);
