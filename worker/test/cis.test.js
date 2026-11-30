/**
 * CIS arithmetic, checked against HMRC's own worked examples.
 *
 * The examples in CIS340 are the closest thing to an authority we can test
 * against: if our numbers differ from theirs on their own figures, we are
 * wrong. They also pin the rule that is easiest to get backwards — materials
 * are taken inclusive of VAT for a subcontractor who is not VAT-registered,
 * and exclusive of VAT for one who is.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateDeduction, deductionRate, taxMonthFor, inTaxMonth, previousTaxMonth,
  deadlineState, CIS_STATUSES, CIS_STATUS_KEYS,
} from '../src/cis.js';

/* --------------------------------------------------- HMRC worked examples */

test("HMRC's example: subcontractor not registered for VAT", () => {
  // CIS340: total payment £600, materials £240 inclusive of VAT, 20% → £72
  // deducted, £528 net.
  const r = calculateDeduction({ gross: 600, materials: 240, status: 'net' });
  assert.equal(r.gross, 600);
  assert.equal(r.liable, 360);
  assert.equal(r.deduction, 72);
  assert.equal(r.net_paid, 528);
});

test("HMRC's example D3: VAT-registered painter", () => {
  // Total £600 and materials £200, both excluding VAT; £400 liable, £80 at 20%.
  const r = calculateDeduction({ gross: 600, materials: 200, status: 'net' });
  assert.equal(r.gross, 600);
  assert.equal(r.liable, 400);
  assert.equal(r.deduction, 80);
});

test('VAT is outside the deduction but still leaves the bank', () => {
  // £1,000 labour + £200 VAT. The deduction is 20% of 1,000, not of 1,200, and
  // the subcontractor is paid 1,200 - 200 = 1,000.
  const r = calculateDeduction({ gross: 1000, vat: 200, status: 'net' });
  assert.equal(r.liable, 1000);
  assert.equal(r.deduction, 200);
  assert.equal(r.net_paid, 1000);
});

test('a CITB levy is outside the deduction too', () => {
  const r = calculateDeduction({ gross: 1000, citb_levy: 100, status: 'net' });
  assert.equal(r.gross, 1000, 'the levy is part of what was invoiced');
  assert.equal(r.liable, 900, 'but not part of what is deducted from');
  assert.equal(r.deduction, 180);
});

/* ------------------------------------------------------------------ rates */

test('the three rates are 0, 20 and 30 per cent', () => {
  assert.equal(deductionRate('gross'), 0);
  assert.equal(deductionRate('net'), 0.20);
  assert.equal(deductionRate('unregistered'), 0.30);
  assert.equal(deductionRate('none'), 0);
});

test('gross payment status deducts nothing, but is still in the scheme', () => {
  const r = calculateDeduction({ gross: 5000, status: 'gross' });
  assert.equal(r.deduction, 0);
  assert.equal(r.net_paid, 5000);
  assert.equal(r.in_scheme, true, 'gross-status payments still go on the return');
});

test('someone outside the scheme is not on the return at all', () => {
  assert.equal(CIS_STATUSES.none.in_scheme, false);
});

test('an unverified subcontractor is deducted at 30', () => {
  const r = calculateDeduction({ gross: 1000, status: 'unregistered' });
  assert.equal(r.deduction, 300);
  assert.equal(r.net_paid, 700);
});

test('an unknown status is refused rather than guessed at', () => {
  assert.throws(() => calculateDeduction({ labour: 100, status: 'maybe' }), /Unknown CIS status/);
  assert.throws(() => deductionRate(''), /Unknown CIS status/);
});

test('a negative or nonsense amount is refused', () => {
  assert.throws(() => calculateDeduction({ gross: -100, status: 'net' }), /gross/);
  assert.throws(() => calculateDeduction({ gross: 100, materials: 'lots', status: 'net' }), /materials/);
  assert.throws(() => calculateDeduction({ gross: NaN, status: 'net' }), /gross/);
});

test('materials larger than the invoice are refused, not quietly zeroed', () => {
  // The likeliest cause is a materials figure that includes VAT against a total
  // that does not. Clamping it would file a return saying no labour was paid.
  assert.throws(
    () => calculateDeduction({ gross: 100, materials: 500, status: 'net' }),
    /cannot be more than the invoice total/,
  );
  assert.throws(
    () => calculateDeduction({ gross: 1000, materials: 950, citb_levy: 100, status: 'net' }),
    /CITB levy/,
  );
});

test('materials equal to the whole invoice leave nothing to deduct', () => {
  // Legitimate: a materials-only invoice. No labour, so no deduction, and the
  // payment still belongs on the return.
  const r = calculateDeduction({ gross: 500, materials: 500, status: 'net' });
  assert.equal(r.liable, 0);
  assert.equal(r.deduction, 0);
  assert.equal(r.net_paid, 500);
});

test('the liable amount is the labour, however it was arrived at', () => {
  const r = calculateDeduction({ gross: 600, materials: 240, status: 'net' });
  assert.equal(r.labour, r.liable);
  assert.equal(r.labour, 360);
});

test('pennies round the way money does, not the way floats do', () => {
  const r = calculateDeduction({ gross: 333.33, status: 'net' });
  assert.equal(r.deduction, 66.67);
  const s = calculateDeduction({ gross: 0.03, status: 'unregistered' });
  assert.equal(s.deduction, 0.01);
});

test('the workings show every figure that went into the answer', () => {
  const r = calculateDeduction({ gross: 600, materials: 200, vat: 120, status: 'net' });
  const text = r.workings.join('\n');
  assert.match(text, /£600\.00/, 'the gross');
  assert.match(text, /materials.*£200\.00/i);
  assert.match(text, /liable to deduction: £400\.00/i);
  assert.match(text, /20%: £80\.00/);
  assert.match(text, /VAT: £120\.00/);
  assert.match(text, /Net payment.*£640\.00/i);
});

test('a line with nothing in it is not printed', () => {
  const r = calculateDeduction({ gross: 500, status: 'net' });
  assert.ok(!r.workings.some((l) => /materials/i.test(l)), 'no materials line when there are none');
  assert.ok(!r.workings.some((l) => /levy/i.test(l)));
  assert.ok(!r.workings.some((l) => /Plus VAT/i.test(l)));
});

/* ------------------------------------------------------------ tax months */

test('a tax month runs from the 6th to the 5th', () => {
  const p = taxMonthFor('2026-05-20');
  assert.equal(p.start, '2026-05-06');
  assert.equal(p.end, '2026-06-05');
  assert.equal(p.label, '6 May to 5 June 2026');
});

test('the 5th belongs to the month that is ending, not the one starting', () => {
  assert.equal(taxMonthFor('2026-06-05').start, '2026-05-06');
  assert.equal(taxMonthFor('2026-06-06').start, '2026-06-06');
});

test('it crosses the new year without losing a month', () => {
  const dec = taxMonthFor('2026-12-20');
  assert.equal(dec.start, '2026-12-06');
  assert.equal(dec.end, '2027-01-05');
  assert.equal(dec.label, '6 December to 5 January 2027');

  const jan = taxMonthFor('2027-01-02');
  assert.equal(jan.start, '2026-12-06', 'the 2nd of January is still December\'s month');
  assert.equal(jan.end, '2027-01-05');
});

test('everything is due 14 days after the month ends, and 17 if paid online', () => {
  const p = taxMonthFor('2026-05-20');          // ends 5 June
  assert.equal(p.return_due_by, '2026-06-19');
  assert.equal(p.statement_due_by, '2026-06-19');
  assert.equal(p.pay_hmrc_by, '2026-06-19');
  assert.equal(p.pay_hmrc_by_electronic, '2026-06-22');
});

test('a February month end still lands on the 19th', () => {
  const p = taxMonthFor('2027-01-20');          // ends 5 Feb
  assert.equal(p.end, '2027-02-05');
  assert.equal(p.return_due_by, '2027-02-19');
});

test('the previous month is the one that ends the day this one starts', () => {
  const p = taxMonthFor('2026-05-20');
  const prev = previousTaxMonth(p);
  assert.equal(prev.end, '2026-05-05');
  assert.equal(prev.start, '2026-04-06');
});

test('a payment belongs to a month by its payment date', () => {
  const p = taxMonthFor('2026-05-20');
  assert.equal(inTaxMonth('2026-05-06', p), true, 'the first day');
  assert.equal(inTaxMonth('2026-06-05', p), true, 'the last day');
  assert.equal(inTaxMonth('2026-05-05', p), false);
  assert.equal(inTaxMonth('2026-06-06', p), false);
});

test('a date that is not a date is refused', () => {
  assert.throws(() => taxMonthFor('next tuesday'), /Not a date/);
  assert.throws(() => taxMonthFor(''), /Not a date/);
  assert.throws(() => taxMonthFor('2026-13-45'), /Not a date/);
});

/* -------------------------------------------------------------- deadlines */

test('a deadline knows whether it has passed, and by how much', () => {
  assert.deepEqual(deadlineState('2026-06-19', '2026-06-01'),
    { due_by: '2026-06-19', days_remaining: 18, overdue: false, days_overdue: 0, due_soon: false });
  assert.equal(deadlineState('2026-06-19', '2026-06-15').due_soon, true);
  assert.equal(deadlineState('2026-06-19', '2026-06-19').overdue, false, 'the due date itself is not late');
  const late = deadlineState('2026-06-19', '2026-06-25');
  assert.equal(late.overdue, true);
  assert.equal(late.days_overdue, 6);
});

test('every status has a rate, a label and a scheme flag', () => {
  for (const k of CIS_STATUS_KEYS) {
    const s = CIS_STATUSES[k];
    assert.equal(typeof s.rate, 'number', k);
    assert.ok(s.rate >= 0 && s.rate <= 1, k);
    assert.ok(s.label, k);
    assert.equal(typeof s.in_scheme, 'boolean', k);
  }
});

/* ------------------------------------------------------- monthly return */

import { monthlyReturn, statementFor } from '../src/cis.js';

const PEOPLE = new Map([
  ['p1', { id: 'p1', name: 'Dave Mullen', utr: '1234567890', cis_status: 'net' }],
  ['p2', { id: 'p2', name: 'Alan Reed', utr: null, cis_status: 'unregistered' }],
  ['p3', { id: 'p3', name: 'Gross Ltd', utr: '9999999999', cis_status: 'gross' }],
  ['p4', { id: 'p4', name: 'Our Own Lad', cis_status: 'none' }],
]);

/** Build a payment row the way the API stores one. */
function pay(person_id, paid_on, gross, materials = 0, status = 'net') {
  const c = calculateDeduction({ gross, materials, status });
  return {
    person_id, paid_on, status,
    gross: c.gross, materials: c.materials, liable: c.liable,
    deduction: c.deduction, net_paid: c.net_paid,
  };
}

const MAY = taxMonthFor('2026-05-20');

test('the return groups by subcontractor and totals what is owed to HMRC', () => {
  const r = monthlyReturn([
    pay('p1', '2026-05-10', 600, 240),
    pay('p1', '2026-05-28', 1000),
    pay('p2', '2026-06-01', 500, 0, 'unregistered'),
  ], MAY, PEOPLE);

  assert.equal(r.rows.length, 2);
  const dave = r.rows.find((x) => x.name === 'Dave Mullen');
  assert.equal(dave.payments, 2);
  assert.equal(dave.gross, 1600);
  assert.equal(dave.deduction, 272, '72 on the first + 200 on the second');
  assert.equal(r.totals.deduction, 422, 'plus 150 from the 30% one');
  assert.equal(r.totals.subcontractors, 2);
});

test('only payments made inside the tax month are on it', () => {
  const r = monthlyReturn([
    pay('p1', '2026-05-05', 1000),   // the month before
    pay('p1', '2026-05-06', 1000),   // first day
    pay('p1', '2026-06-05', 1000),   // last day
    pay('p1', '2026-06-06', 1000),   // the month after
  ], MAY, PEOPLE);
  assert.equal(r.rows[0].payments, 2);
  assert.equal(r.totals.gross, 2000);
});

test('a gross-status subcontractor is on the return with a nil deduction', () => {
  const r = monthlyReturn([pay('p3', '2026-05-10', 5000, 0, 'gross')], MAY, PEOPLE);
  assert.equal(r.rows.length, 1);
  assert.equal(r.rows[0].deduction, 0);
  assert.equal(r.totals.gross, 5000, 'the payment is still declared');
});

test('someone outside the scheme is kept off the return, visibly', () => {
  const r = monthlyReturn([
    pay('p1', '2026-05-10', 1000),
    pay('p4', '2026-05-10', 800, 0, 'none'),
  ], MAY, PEOPLE);
  assert.equal(r.rows.length, 1);
  assert.equal(r.excluded.length, 1);
  assert.equal(r.excluded[0].name, 'Our Own Lad');
  assert.equal(r.totals.gross, 1000, 'and not counted in the totals');
});

test('a month with no payments is a nil return, not nothing', () => {
  const r = monthlyReturn([], MAY, PEOPLE);
  assert.equal(r.nil_return, true);
  assert.equal(r.totals.deduction, 0);
  // Not filing a nil return is penalised exactly as a missed return is, so the
  // caller must be able to tell "nothing happened" from "nothing to do".
  assert.equal(r.rows.length, 0);
});

test('it says what would stop the return being filed', () => {
  const r = monthlyReturn([
    pay('p2', '2026-05-10', 500, 0, 'unregistered'),
  ], MAY, PEOPLE);
  assert.match(r.blockers.join('; '), /Alan Reed: no UTR/);
  assert.match(r.blockers.join('; '), /verification number/);
});

test('a complete subcontractor raises nothing', () => {
  const r = monthlyReturn([pay('p1', '2026-05-10', 600, 240)], MAY, PEOPLE);
  assert.deepEqual(r.blockers, []);
});

test('deadlines are reported against a given day', () => {
  const r = monthlyReturn([pay('p1', '2026-05-10', 600)], MAY, PEOPLE, '2026-06-20');
  assert.equal(r.deadlines.return.overdue, true);
  assert.equal(r.deadlines.return.days_overdue, 1);
  assert.equal(r.deadlines.payment.due_by, '2026-06-22', 'electronic payment gets 17 days');
  assert.equal(r.deadlines.payment.overdue, false);
});

/* ----------------------------------------------------------- statements */

test('a statement carries the figures HMRC requires', () => {
  const s = statementFor({
    payments: [pay('p1', '2026-05-10', 600, 240), pay('p1', '2026-05-20', 400)],
    person: PEOPLE.get('p1'),
    period: MAY,
    business: { name: 'Raif Scaffolding', employer_reference: '123/AB456' },
  });
  assert.equal(s.contractor.employer_reference, '123/AB456');
  assert.equal(s.subcontractor.utr, '1234567890');
  assert.equal(s.tax_month_ends, '2026-06-05');
  assert.equal(s.gross, 1000);
  assert.equal(s.materials, 240);
  assert.equal(s.deduction, 152, '72 + 80');
  assert.deepEqual(s.missing, []);
});

test('a verification number is only required at the higher rate', () => {
  const at20 = statementFor({
    payments: [pay('p1', '2026-05-10', 600)],
    person: PEOPLE.get('p1'),
    period: MAY,
    business: { name: 'X', employer_reference: '1' },
  });
  assert.equal(at20.subcontractor.verification_number, null);
  assert.deepEqual(at20.missing, [], 'not needed at 20%');

  const at30 = statementFor({
    payments: [pay('p2', '2026-05-10', 600, 0, 'unregistered')],
    person: PEOPLE.get('p2'),
    period: MAY,
    business: { name: 'X', employer_reference: '1' },
  });
  assert.match(at30.missing.join('; '), /verification number/);
});

test('a statement names what is missing rather than printing a blank', () => {
  const s = statementFor({
    payments: [pay('p2', '2026-05-10', 600, 0, 'unregistered')],
    person: PEOPLE.get('p2'),
    period: MAY,
    business: {},
  });
  assert.match(s.missing.join('; '), /employer reference/);
  assert.match(s.missing.join('; '), /their UTR/);
});

test('a statement covers one subcontractor and one month only', () => {
  const s = statementFor({
    payments: [
      pay('p1', '2026-05-10', 600),
      pay('p2', '2026-05-11', 900, 0, 'unregistered'),  // someone else
      pay('p1', '2026-06-20', 700),                     // next month
    ],
    person: PEOPLE.get('p1'),
    period: MAY,
    business: { name: 'X', employer_reference: '1' },
  });
  assert.equal(s.payments.length, 1);
  assert.equal(s.gross, 600);
});
