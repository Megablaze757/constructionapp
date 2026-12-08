/**
 * The VAT return boxes.
 *
 * Two rules carry almost all the risk, and they are mirror images:
 *
 *   a reverse-charge SALE      → box 6 only, nothing in box 1
 *   a reverse-charge PURCHASE  → box 1 and box 4 and box 7, nothing in box 6
 *
 * Getting the first wrong declares VAT that is the customer's to declare.
 * Getting the second wrong understates what you owe. Most of what follows is
 * about those two.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  vatPeriodFor, previousVatPeriod, vatReturn, VAT_SCHEMES, VAT_SCHEME_KEYS,
} from '../src/vat-return.js';

/* ------------------------------------------------------------- periods */

test('stagger 1 quarters end in March, June, September and December', () => {
  assert.equal(vatPeriodFor('2026-05-20', 'stagger_1').start, '2026-04-01');
  assert.equal(vatPeriodFor('2026-05-20', 'stagger_1').end, '2026-06-30');
  assert.equal(vatPeriodFor('2026-01-15', 'stagger_1').end, '2026-03-31');
  assert.equal(vatPeriodFor('2026-12-08', 'stagger_1').end, '2026-12-31');
});

test('stagger 2 ends in April, July, October and January', () => {
  const p = vatPeriodFor('2026-05-20', 'stagger_2');
  assert.equal(p.start, '2026-05-01');
  assert.equal(p.end, '2026-07-31');
});

test('stagger 3 ends in May, August, November and February', () => {
  const p = vatPeriodFor('2026-12-08', 'stagger_3');
  assert.equal(p.start, '2026-12-01');
  assert.equal(p.end, '2027-02-28');
});

test('a stagger that straddles the new year keeps the right year', () => {
  // Stagger 2's last quarter runs Nov to Jan.
  const jan = vatPeriodFor('2027-01-10', 'stagger_2');
  assert.equal(jan.start, '2026-11-01');
  assert.equal(jan.end, '2027-01-31');
});

test('monthly is a month', () => {
  const p = vatPeriodFor('2026-02-14', 'monthly');
  assert.equal(p.start, '2026-02-01');
  assert.equal(p.end, '2026-02-28', 'and knows how long February is');
  assert.equal(vatPeriodFor('2028-02-14', 'monthly').end, '2028-02-29', 'leap years included');
});

test('the return and the payment are due one month and seven days after', () => {
  assert.equal(vatPeriodFor('2026-05-20', 'stagger_1').due_by, '2026-08-07');
  assert.equal(vatPeriodFor('2026-12-08', 'stagger_1').due_by, '2027-02-07');
  assert.equal(vatPeriodFor('2026-02-14', 'monthly').due_by, '2026-04-07');
});

test('the previous period is the one ending the day before this starts', () => {
  const p = vatPeriodFor('2026-05-20', 'stagger_1');
  const prev = previousVatPeriod(p);
  assert.equal(prev.end, '2026-03-31');
  assert.equal(prev.start, '2026-01-01');
  assert.equal(prev.scheme, 'stagger_1', 'and keeps the scheme');
});

test('an unknown scheme or a non-date is refused', () => {
  assert.throws(() => vatPeriodFor('2026-05-20', 'whenever'), /Unknown VAT scheme/);
  assert.throws(() => vatPeriodFor('soon'), /Not a date/);
});

test('every scheme has a label and a sane shape', () => {
  for (const k of VAT_SCHEME_KEYS) {
    const s = VAT_SCHEMES[k];
    assert.ok(s.label, k);
    assert.ok(s.months === 1 || s.months === 3, k);
    assert.ok(s.offset >= 0 && s.offset < 3, k);
  }
});

/* --------------------------------------------------------------- boxes */

const Q = vatPeriodFor('2026-05-20', 'stagger_1');   // 1 Apr – 30 Jun 2026

const sale = (net, treatment, vat, issued = '2026-05-10', status = 'sent') =>
  ({ issued_on: issued, status, vat: { treatment, net, vat } });

const purchase = (net, { reverse = false, rcVat = 0, vat = 0, paid = '2026-05-10' } = {}) =>
  ({ paid_on: paid, net_excluding_vat: net, reverse_charged: reverse, reverse_charge_vat: rcVat, vat });

test('an ordinary sale puts VAT in box 1 and the net in box 6', () => {
  const r = vatReturn({ invoices: [sale(1000, 'normal', 200)], period: Q });
  assert.equal(r.boxes[1].value, 200);
  assert.equal(r.boxes[6].value, 1000);
});

test('a reverse-charge SALE puts nothing in box 1 — that is the customer\'s to declare', () => {
  const r = vatReturn({ invoices: [sale(1000, 'reverse_charge', 200)], period: Q });
  assert.equal(r.boxes[1].value, 0, 'no output tax on a sale you did not charge VAT on');
  assert.equal(r.boxes[6].value, 1000, 'but the net value is still a sale');
  assert.equal(r.boxes[7].value, 0, 'and it is not a purchase');
});

test('a reverse-charge PURCHASE goes in boxes 1, 4 and 7 — and not 6', () => {
  const r = vatReturn({
    purchases: [purchase(1000, { reverse: true, rcVat: 200 })],
    period: Q,
  });
  assert.equal(r.boxes[1].value, 200, 'you account for the VAT they did not charge');
  assert.equal(r.boxes[4].value, 200, 'and reclaim it');
  assert.equal(r.boxes[7].value, 1000, 'the net is a purchase');
  assert.equal(r.boxes[6].value, 0, 'it is emphatically not a sale');
  assert.equal(r.boxes[5].value, 0, 'so it nets to nothing, which is the point');
});

test('the two sides together, on the same figures', () => {
  // Sell £5,000 reverse-charged, buy £2,000 reverse-charged from a sub.
  const r = vatReturn({
    invoices: [sale(5000, 'reverse_charge', 1000)],
    purchases: [purchase(2000, { reverse: true, rcVat: 400 })],
    period: Q,
  });
  assert.equal(r.boxes[1].value, 400, 'only the purchase side produces output tax');
  assert.equal(r.boxes[4].value, 400);
  assert.equal(r.boxes[5].value, 0);
  assert.equal(r.boxes[6].value, 5000, 'the sale');
  assert.equal(r.boxes[7].value, 2000, 'the purchase');
});

test('a sub who did charge VAT is an ordinary purchase', () => {
  const r = vatReturn({ purchases: [purchase(1000, { vat: 200 })], period: Q });
  assert.equal(r.boxes[1].value, 0, 'nothing to self-account');
  assert.equal(r.boxes[4].value, 200, 'just input tax');
  assert.equal(r.boxes[7].value, 1000);
});

test('zero-rated sales count towards box 6 even though they carry no VAT', () => {
  const r = vatReturn({ invoices: [sale(10000, 'normal', 0)], period: Q });
  assert.equal(r.boxes[1].value, 0);
  assert.equal(r.boxes[6].value, 10000, 'turnover is turnover');
});

test('box 3 is 1 plus 2, box 5 is the difference, and it says which way', () => {
  const owing = vatReturn({ invoices: [sale(1000, 'normal', 200)], period: Q });
  assert.equal(owing.boxes[3].value, 200);
  assert.equal(owing.boxes[5].value, 200);
  assert.equal(owing.owes_hmrc, true);
  assert.match(owing.boxes[5].label, /to pay HMRC/);

  const reclaiming = vatReturn({ purchases: [purchase(1000, { vat: 200 })], period: Q });
  assert.equal(reclaiming.boxes[5].value, 200);
  assert.equal(reclaiming.owes_hmrc, false);
  assert.match(reclaiming.boxes[5].label, /to reclaim from HMRC/);
});

test('box 5 is never negative, because it is a difference', () => {
  const r = vatReturn({ purchases: [purchase(5000, { vat: 1000 })], period: Q });
  assert.ok(r.boxes[5].value >= 0);
  assert.equal(r.boxes[5].value, 1000);
});

/* ------------------------------------------------------- what is counted */

test('only invoices inside the period are counted', () => {
  const r = vatReturn({
    invoices: [
      sale(100, 'normal', 20, '2026-03-31'),   // the quarter before
      sale(200, 'normal', 40, '2026-04-01'),   // first day
      sale(400, 'normal', 80, '2026-06-30'),   // last day
      sale(800, 'normal', 160, '2026-07-01'),  // the quarter after
    ],
    period: Q,
  });
  assert.equal(r.boxes[6].value, 600);
  assert.equal(r.counts.invoices, 2);
});

test('drafts and voids are left out, and it says so', () => {
  const r = vatReturn({
    invoices: [
      sale(1000, 'normal', 200, '2026-05-10', 'draft'),
      sale(2000, 'normal', 400, '2026-05-10', 'void'),
      sale(3000, 'normal', 600, '2026-05-10', 'sent'),
    ],
    period: Q,
  });
  assert.equal(r.boxes[6].value, 3000);
  assert.ok(r.assumptions.some((a) => /draft and void/i.test(a)));
});

test('an invoice with no VAT recorded is not guessed at', () => {
  // Raised before VAT was set up. Including it at 20% would invent a liability.
  const r = vatReturn({
    invoices: [{ issued_on: '2026-05-10', status: 'sent', amount: 1000, vat: null }],
    period: Q,
  });
  assert.equal(r.boxes[1].value, 0);
  assert.equal(r.boxes[6].value, 0);
  assert.equal(r.counts.invoices, 0);
});

test('a quiet quarter is a nil return, not an error', () => {
  const r = vatReturn({ period: Q });
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9]) assert.equal(r.boxes[n].value, 0, `box ${n}`);
  assert.equal(r.counts.invoices, 0);
});

/* ---------------------------------------------------------- the honesty */

test('it always says what it cannot see', () => {
  const r = vatReturn({ invoices: [sale(1000, 'normal', 200)], period: Q });
  const text = r.not_included.join(' ');
  assert.match(text, /materials/i, 'purchases it does not record');
  assert.match(text, /boxes 4 and 7 are understated/i, 'and which boxes that breaks');
  assert.match(text, /Northern Ireland/i);
  assert.ok(r.not_included.length >= 4);
});

test('and warns anyone on cash accounting that this is the wrong basis', () => {
  const r = vatReturn({ period: Q });
  assert.ok(r.assumptions.some((a) => /cash accounting/i.test(a)));
});

test('the workings separate the two sources of box 1', () => {
  const r = vatReturn({
    invoices: [sale(1000, 'normal', 200)],
    purchases: [purchase(500, { reverse: true, rcVat: 100 })],
    period: Q,
  });
  assert.equal(r.workings.output_tax_on_sales, 200);
  assert.equal(r.workings.output_tax_self_accounted, 100);
  assert.equal(r.boxes[1].value, 300, 'which add up to box 1');
});

test('the deadline is reported against a given day', () => {
  const r = vatReturn({ period: Q, today: '2026-08-01' });
  assert.equal(r.deadline.due_by, '2026-08-07');
  assert.equal(r.deadline.days_remaining, 6);
  assert.equal(r.deadline.due_soon, true);
  assert.equal(r.deadline.overdue, false);

  const late = vatReturn({ period: Q, today: '2026-08-20' });
  assert.equal(late.deadline.overdue, true);
  assert.equal(late.deadline.days_overdue, 13);
});

test('pennies add up the way money does', () => {
  const r = vatReturn({
    invoices: [sale(33.33, 'normal', 6.67), sale(33.33, 'normal', 6.67), sale(33.34, 'normal', 6.67)],
    period: Q,
  });
  assert.equal(r.boxes[6].value, 100);
  assert.equal(r.boxes[1].value, 20.01);
});
