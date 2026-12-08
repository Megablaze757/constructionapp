-- live-safe: may be applied to a database with real data in it
--
-- The purchase side of VAT, and the scheme the return runs on.
--
-- When a VAT-registered subcontractor invoices you under the domestic reverse
-- charge they charge no VAT, and you account for it yourself: it goes in box 1
-- of your return as output tax and comes back in box 4 as input tax. Net
-- effect nil, but both figures have to appear, and neither can be worked out
-- later from a payment that only records what was charged — because what was
-- charged is nothing, and so is what a zero-rated supply charges.
--
-- So it is recorded at the time, explicitly, rather than inferred afterwards
-- from an absence.

CREATE TABLE IF NOT EXISTS subcontractor_payment_vat (
  payment_id         TEXT PRIMARY KEY REFERENCES subcontractor_payments(id) ON DELETE CASCADE,
  -- Did they reverse-charge us?
  reverse_charged    INTEGER NOT NULL DEFAULT 0 CHECK (reverse_charged IN (0,1)),
  -- The VAT they did not charge, which we account for. Zero when they did
  -- charge, or when there was none to charge.
  reverse_charge_vat REAL NOT NULL DEFAULT 0 CHECK (reverse_charge_vat >= 0),
  reverse_charge_rate REAL NOT NULL DEFAULT 0 CHECK (reverse_charge_rate >= 0 AND reverse_charge_rate <= 1),
  created_at         TEXT NOT NULL DEFAULT (datetime('now'))
);
