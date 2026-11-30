/* ------------------------------------------------------------------------- *
 * GENERATED FILE — DO NOT EDIT.
 * Built by worker/scripts/build-generated.mjs from worker/src/cis.js.
 * Edit the source and run: npm run build:generated
 * ------------------------------------------------------------------------- */

/**
 * The Construction Industry Scheme.
 *
 * If you pay subcontractors for construction work in the UK, HMRC requires you
 * to deduct tax from what you pay them, file a return every tax month, and give
 * each subcontractor a statement of what you deducted. It is the heaviest
 * recurring piece of paperwork a small builder carries, it runs on a calendar
 * nobody remembers (the 6th to the 5th), and it is penalised from the first day
 * it is late.
 *
 * The arithmetic is small and the rules are specific, so they live here, in one
 * tested place, rather than in a spreadsheet that gets copied each month.
 *
 * ## What the rules actually are
 *
 * The deduction is taken from the **labour element only**. These are outside it
 * and must be subtracted before the rate is applied:
 *
 *   - materials the subcontractor paid for themselves
 *   - VAT
 *   - any CITB levy
 *
 * and the VAT treatment of materials depends on the subcontractor, which is the
 * part that is easy to get wrong:
 *
 *   - **VAT-registered subcontractor** — work to amounts *excluding* VAT. They
 *     reclaim the VAT on their materials, so it was never their cost.
 *   - **not VAT-registered** — the materials figure is what they actually paid,
 *     *including* VAT, because the VAT is a real cost to them.
 *
 * Materials only reduce the deduction where the subcontractor paid for them
 * directly. HMRC expects evidence — receipts — and an estimate where there is
 * none, so `materials_evidence` is recorded against every payment rather than
 * assumed.
 *
 * ## What this module is not
 *
 * It is a record and an arithmetic check, not tax advice and not a filing. The
 * figures still have to be read before they are submitted, which is why every
 * result carries its own workings rather than just a number.
 *
 * Rules verified against HMRC CIS340 and the CISR manual, November 2026. Rates
 * and deadlines change; `REVIEWED` below says when they were last checked.
 */

import { money } from './pricing.js';

export const REVIEWED = '2026-11-30';

/**
 * What to deduct, by the subcontractor's status with HMRC.
 *
 *   gross        verified for gross payment — nothing is deducted
 *   net          registered and matched at verification — 20%
 *   unregistered not registered, or could not be matched — 30%
 *
 * `none` is for someone who is not in the scheme at all: your own employees on
 * PAYE, and anyone doing work that is not construction. Recording that
 * explicitly is the point — "no deduction" should be a decision, not a blank.
 */
export const CIS_STATUSES = {
  none: { rate: 0, label: 'Not in the scheme', in_scheme: false },
  gross: { rate: 0, label: 'Gross payment status', in_scheme: true },
  net: { rate: 0.20, label: 'Registered — 20%', in_scheme: true },
  unregistered: { rate: 0.30, label: 'Not registered — 30%', in_scheme: true },
};

export const CIS_STATUS_KEYS = Object.keys(CIS_STATUSES);

export function deductionRate(status) {
  const spec = CIS_STATUSES[status];
  if (!spec) throw new Error(`Unknown CIS status: ${status}`);
  return spec.rate;
}

/**
 * Work out one payment to one subcontractor.
 *
 * Every figure that went into the answer comes back with it, because this is
 * copied onto a statement and onto a return, and a number whose origin cannot
 * be seen cannot be checked.
 *
 * The inputs are what the subcontractor's invoice says, not a breakdown the
 * builder has to work out first. Their invoice shows a total and a materials
 * figure; the labour is the difference, and making someone compute that by hand
 * before typing it in is where a wrong return comes from.
 *
 * @param {object} p
 * @param {number} p.gross       the invoice total, excluding VAT
 * @param {number} [p.materials] what the subcontractor paid for materials. For
 *                               a VAT-registered subcontractor this excludes
 *                               VAT; for one who is not, it includes it.
 * @param {number} [p.citb_levy] any CITB levy within the payment
 * @param {number} [p.vat]       VAT charged by the subcontractor, if any
 * @param {string} p.status      a key of CIS_STATUSES
 */
export function calculateDeduction({
  gross: grossIn = 0,
  materials = 0,
  citb_levy: citbLevy = 0,
  vat = 0,
  status = 'net',
} = {}) {
  for (const [name, v] of Object.entries({ gross: grossIn, materials, citb_levy: citbLevy, vat })) {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) {
      throw new Error(`${name} must be a number of pounds, zero or more — got ${JSON.stringify(v)}`);
    }
  }
  const spec = CIS_STATUSES[status];
  if (!spec) throw new Error(`Unknown CIS status: ${status}`);

  const gross = money(Number(grossIn));
  const materialsAmount = money(Number(materials));
  const levy = money(Number(citbLevy));
  const vatAmount = money(Number(vat));

  // Materials and the levy cannot exceed the invoice they are part of. This is
  // a typo, not an edge case — silently clamping it to zero would file a return
  // saying no labour was paid, so it is refused and named.
  const outside = money(materialsAmount + levy);
  if (outside > gross) {
    throw new Error(
      `Materials${levy ? ' and the CITB levy' : ''} (£${outside.toFixed(2)}) cannot be more than the `
      + `invoice total excluding VAT (£${gross.toFixed(2)}). Check which figures include VAT.`,
    );
  }

  // Materials, VAT and the levy are outside the scheme. What is left is the
  // labour, and it is written as a subtraction because that is the shape of
  // HMRC's worked examples and of the statement the subcontractor receives.
  const liable = money(gross - outside);
  const labourAmount = liable;

  const rate = spec.rate;
  const deduction = money(liable * rate);

  // What actually leaves the bank: everything invoiced, plus VAT, less the
  // deduction. The subcontractor claims the deduction back from HMRC later.
  const net = money(gross + vatAmount - deduction);

  return {
    status,
    status_label: spec.label,
    in_scheme: spec.in_scheme,
    rate,
    rate_pct: Math.round(rate * 100),
    labour: labourAmount,
    materials: materialsAmount,
    citb_levy: levy,
    vat: vatAmount,
    gross,
    liable,
    deduction,
    net_paid: net,
    // The sum as a person would write it out, for the screen and the statement.
    workings: [
      `Payment excluding VAT: ${gbp(gross)}`,
      ...(materialsAmount ? [`Less materials the subcontractor paid for: ${gbp(materialsAmount)}`] : []),
      ...(levy ? [`Less CITB levy: ${gbp(levy)}`] : []),
      `Amount liable to deduction: ${gbp(liable)}`,
      `Deducted at ${Math.round(rate * 100)}%: ${gbp(deduction)}`,
      ...(vatAmount ? [`Plus VAT: ${gbp(vatAmount)}`] : []),
      `Net payment to the subcontractor: ${gbp(net)}`,
    ],
  };
}

const gbp = (n) => `£${Number(n).toFixed(2)}`;

/* ------------------------------------------------------------- tax months */

const pad = (n) => String(n).padStart(2, '0');
const iso = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;

function addDays(isoDate, days) {
  const t = Date.parse(`${isoDate}T00:00:00Z`) + days * 86400000;
  return new Date(t).toISOString().slice(0, 10);
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];

/**
 * The tax month a payment falls in, and every date that follows from it.
 *
 * A CIS tax month runs from the 6th of one month to the 5th of the next, and
 * what matters is the date the subcontractor was *paid*, not the date they
 * invoiced. Everything downstream is 14 days after the month ends:
 *
 *   the return to HMRC          within 14 days  → the 19th
 *   the statement to the sub    within 14 days  → the 19th
 *   the money to HMRC           within 14 days  → the 19th
 *                               17 if paid electronically → the 22nd
 */
export function taxMonthFor(paidOn) {
  const date = String(paidOn).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
    throw new Error(`Not a date: ${JSON.stringify(paidOn)}`);
  }
  const [y, m, d] = date.split('-').map(Number);

  // On or after the 6th the month has begun; before it, we are still in the one
  // that started last month.
  let startY = y;
  let startM = m;
  if (d < 6) {
    startM = m - 1;
    if (startM === 0) { startM = 12; startY = y - 1; }
  }
  let endY = startY;
  let endM = startM + 1;
  if (endM === 13) { endM = 1; endY = startY + 1; }

  const start = iso(startY, startM, 6);
  const end = iso(endY, endM, 5);

  return {
    start,
    end,
    // How HMRC names it: the month is identified by the date it ends.
    key: end,
    label: `6 ${MONTHS[startM - 1]} to 5 ${MONTHS[endM - 1]} ${endY}`,
    short: `to 5 ${MONTHS[endM - 1].slice(0, 3)} ${endY}`,
    return_due_by: addDays(end, 14),
    statement_due_by: addDays(end, 14),
    pay_hmrc_by: addDays(end, 14),
    pay_hmrc_by_electronic: addDays(end, 17),
  };
}

/** True when `date` is inside the tax month, by payment date. */
export function inTaxMonth(date, period) {
  const d = String(date).slice(0, 10);
  return d >= period.start && d <= period.end;
}

/** The tax month before this one. */
export function previousTaxMonth(period) {
  return taxMonthFor(addDays(period.start, -1));
}

/**
 * How late something is, and whether it is late at all.
 * Today is passed in rather than read, so the answer is testable.
 */
export function deadlineState(dueBy, today) {
  const days = Math.round(
    (Date.parse(`${dueBy}T00:00:00Z`) - Date.parse(`${String(today).slice(0, 10)}T00:00:00Z`)) / 86400000,
  );
  return {
    due_by: dueBy,
    days_remaining: days,
    overdue: days < 0,
    days_overdue: days < 0 ? -days : 0,
    // Two weeks is the whole window, so "soon" has to mean days, not weeks.
    due_soon: days >= 0 && days <= 5,
  };
}

/* --------------------------------------------------- the monthly return */

/**
 * Everything that goes on one month's return.
 *
 * The return covers payments *made* in the tax month, so it is assembled by
 * payment date and nothing else. A payment to someone outside the scheme is
 * not on it at all; a payment at gross status is, with a nil deduction, which
 * is a distinction HMRC cares about and a spreadsheet usually loses.
 *
 * @param {Array} payments rows with person_id, paid_on, gross, materials,
 *                         citb_levy, vat, status, deduction
 * @param {object} period  from taxMonthFor()
 * @param {Map<string,object>} people  by id, for names and UTRs
 * @param {string} today   ISO date, injected so deadlines are testable
 */
export function monthlyReturn(payments, period, people = new Map(), today = null) {
  const inPeriod = (payments || []).filter((p) => inTaxMonth(p.paid_on, period));

  const bySub = new Map();
  for (const p of inPeriod) {
    const person = people.get(p.person_id) || {};
    // Someone outside the scheme is not a CIS subcontractor, so their payment
    // is not a return entry. Kept visible in `excluded` rather than dropped.
    const row = bySub.get(p.person_id) || {
      person_id: p.person_id,
      name: person.name || p.person_name || 'Unknown',
      utr: person.utr || null,
      verification_number: person.verification_number || null,
      status: p.status,
      status_label: (CIS_STATUSES[p.status] || {}).label || p.status,
      in_scheme: (CIS_STATUSES[p.status] || {}).in_scheme ?? true,
      payments: 0,
      gross: 0,
      materials: 0,
      liable: 0,
      deduction: 0,
      net_paid: 0,
      missing: [],
    };
    row.payments += 1;
    row.gross = money(row.gross + Number(p.gross || 0));
    row.materials = money(row.materials + Number(p.materials || 0));
    row.liable = money(row.liable + Number(p.liable || 0));
    row.deduction = money(row.deduction + Number(p.deduction || 0));
    row.net_paid = money(row.net_paid + Number(p.net_paid || 0));
    bySub.set(p.person_id, row);
  }

  const rows = [...bySub.values()].sort((a, b) => a.name.localeCompare(b.name));

  // What would stop this return being filed, said before it is filed rather
  // than after HMRC rejects it.
  for (const r of rows) {
    if (!r.in_scheme) continue;
    if (!r.utr) r.missing.push('no UTR on file');
    if (r.status === 'unregistered' && !r.verification_number) {
      r.missing.push('deducted at 30% with no verification number');
    }
  }

  const filed = rows.filter((r) => r.in_scheme);
  const excluded = rows.filter((r) => !r.in_scheme);

  return {
    period,
    rows: filed,
    excluded,
    totals: {
      subcontractors: filed.length,
      payments: filed.reduce((n, r) => n + r.payments, 0),
      gross: money(filed.reduce((n, r) => n + r.gross, 0)),
      materials: money(filed.reduce((n, r) => n + r.materials, 0)),
      liable: money(filed.reduce((n, r) => n + r.liable, 0)),
      // What you owe HMRC for this month.
      deduction: money(filed.reduce((n, r) => n + r.deduction, 0)),
      net_paid: money(filed.reduce((n, r) => n + r.net_paid, 0)),
    },
    // A month with no payments is still a return — HMRC expects a nil one, and
    // not filing it is penalised exactly as a missed return is.
    nil_return: filed.length === 0,
    blockers: filed.flatMap((r) => r.missing.map((m) => `${r.name}: ${m}`)),
    deadlines: today
      ? {
        return: deadlineState(period.return_due_by, today),
        statements: deadlineState(period.statement_due_by, today),
        payment: deadlineState(period.pay_hmrc_by_electronic, today),
      }
      : null,
  };
}

/**
 * One subcontractor's payment and deduction statement.
 *
 * They are entitled to this within 14 days of the tax month ending, and they
 * need it to claim the deduction back, so a missing one costs them money
 * rather than merely being untidy. The fields are the ones HMRC requires.
 */
export function statementFor({ payments, person, period, business = {} }) {
  const mine = (payments || [])
    .filter((p) => p.person_id === person.id && inTaxMonth(p.paid_on, period))
    .sort((a, b) => String(a.paid_on).localeCompare(String(b.paid_on)));

  const sum = (f) => money(mine.reduce((n, p) => n + Number(p[f] || 0), 0));
  const status = mine[0]?.status || person.cis_status || 'net';

  return {
    contractor: {
      name: business.name || 'Your business',
      // HMRC requires the employer reference on the statement; it is the one
      // field here we cannot derive, so its absence is reported, not hidden.
      employer_reference: business.employer_reference || null,
    },
    subcontractor: {
      id: person.id,
      name: person.name,
      trading_name: person.trading_name || null,
      utr: person.utr || null,
      // Only required where the higher rate was applied.
      verification_number: status === 'unregistered' ? (person.verification_number || null) : null,
    },
    period,
    tax_month_ends: period.end,
    payments: mine,
    gross: sum('gross'),
    materials: sum('materials'),
    liable: sum('liable'),
    deduction: sum('deduction'),
    net_paid: sum('net_paid'),
    status,
    status_label: (CIS_STATUSES[status] || {}).label || status,
    missing: [
      ...(business.employer_reference ? [] : ['your employer reference (PAYE scheme reference)']),
      ...(person.utr ? [] : ['their UTR']),
      ...(status === 'unregistered' && !person.verification_number
        ? ['the verification number — required when deducting at 30%'] : []),
    ],
  };
}
