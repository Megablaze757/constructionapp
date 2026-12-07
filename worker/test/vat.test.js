/**
 * VAT, and especially the domestic reverse charge.
 *
 * The expensive mistakes here are symmetrical: charge VAT on work that should
 * have been reverse-charged and your customer cannot reclaim it; reverse-charge
 * work that should have been charged and you have under-declared. So these
 * tests walk the decision rather than spot-check it, and the ones that matter
 * most are the exclusions — the cases where the reverse charge looks like it
 * applies and does not.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  decideTreatment, invoiceVat, invoiceBlockers, normaliseVatNumber,
  VAT_RATES, VAT_RATE_KEYS, END_USER_REASONS,
} from '../src/vat.js';

/** A VAT-registered builder billing a VAT-registered contractor in CIS. */
const chain = {
  we_are_vat_registered: true,
  rate_key: 'standard',
  customer_vat_registered: true,
  customer_cis_registered: true,
  not_reverse_charge_reason: null,
};

/* ------------------------------------------------- the ordinary cases */

test('subcontracting to another builder is reverse-charged', () => {
  const d = decideTreatment(chain);
  assert.equal(d.treatment, 'reverse_charge');
  assert.equal(d.rate, 0.20);
  assert.match(d.because, /they account for it/i);
});

test('a homeowner is charged VAT in the normal way', () => {
  const d = decideTreatment({ ...chain, customer_vat_registered: false, customer_cis_registered: false });
  assert.equal(d.treatment, 'normal');
  assert.equal(d.rate, 0.20);
  assert.match(d.because, /not VAT registered/i);
});

test('an unregistered builder charges no VAT at all', () => {
  const d = decideTreatment({ ...chain, we_are_vat_registered: false });
  assert.equal(d.treatment, 'none');
  assert.equal(d.rate, 0);
});

test('and that beats every other consideration', () => {
  // Not registered is first for a reason: nothing downstream can reintroduce
  // VAT onto an invoice from a business that has none to charge.
  for (const rate_key of VAT_RATE_KEYS) {
    const d = decideTreatment({ ...chain, we_are_vat_registered: false, rate_key });
    assert.equal(d.treatment, 'none', rate_key);
    assert.equal(d.rate, 0, rate_key);
  }
});

/* ------------------------------------------------------- the exclusions */

test('zero-rated new build is excluded from the reverse charge, not zero within it', () => {
  // The trap: every other condition for the reverse charge is met. s55A still
  // excludes it, because there is no VAT for the customer to account for.
  const d = decideTreatment({ ...chain, rate_key: 'zero' });
  assert.equal(d.treatment, 'normal', 'not reverse_charge');
  assert.equal(d.rate, 0);
  assert.match(d.because, /excluded from the reverse charge/i);
});

test('work outside the scope of VAT is excluded too', () => {
  const d = decideTreatment({ ...chain, rate_key: 'exempt' });
  assert.equal(d.treatment, 'normal');
  assert.equal(d.rate, 0);
});

test('the reduced rate IS reverse-chargeable, unlike the zero rate', () => {
  // Easy to lump the two together. 5% work between two businesses in the chain
  // is reverse-charged; 0% work is not.
  const d = decideTreatment({ ...chain, rate_key: 'reduced' });
  assert.equal(d.treatment, 'reverse_charge');
  assert.equal(d.rate, 0.05);
});

test('an end user who has said so in writing is charged normally', () => {
  const d = decideTreatment({ ...chain, not_reverse_charge_reason: 'end_user' });
  assert.equal(d.treatment, 'normal');
  assert.equal(d.rate, 0.20);
  assert.match(d.because, /in writing/i);
});

test('so is an intermediary supplier', () => {
  const d = decideTreatment({ ...chain, not_reverse_charge_reason: 'intermediary' });
  assert.equal(d.treatment, 'normal');
});

test('a VAT-registered customer outside CIS is not in the chain', () => {
  const d = decideTreatment({ ...chain, customer_cis_registered: false });
  assert.equal(d.treatment, 'normal');
  assert.match(d.because, /not reported under CIS/i);
});

test('the 5% disregard, once agreed, takes the invoice out of the charge', () => {
  const d = decideTreatment({ ...chain, not_reverse_charge_reason: 'disregard_5pct' });
  assert.equal(d.treatment, 'normal');
  assert.match(d.because, /contract/i);
});

test('an unknown rate or reason is refused rather than guessed at', () => {
  assert.throws(() => decideTreatment({ ...chain, rate_key: 'maybe' }), /Unknown VAT rate/);
  assert.throws(() => decideTreatment({ ...chain, not_reverse_charge_reason: 'because' }),
    /Unknown reason/);
});

/* ------------------------------------------------------------- the money */

test('a normal invoice is chased for the gross', () => {
  const v = invoiceVat({ net: 1000, ...chain, customer_vat_registered: false, customer_cis_registered: false });
  assert.equal(v.net, 1000);
  assert.equal(v.vat, 200);
  assert.equal(v.gross, 1200);
  assert.equal(v.due, 1200, 'they owe you the lot');
});

test('a reverse-charge invoice is chased for the net only', () => {
  // The whole point. Chasing the gross would be chasing money they do not owe
  // you — they pay that VAT to HMRC, not to you.
  const v = invoiceVat({ net: 1000, ...chain });
  assert.equal(v.vat, 200, 'the VAT is still shown');
  assert.equal(v.gross, 1200);
  assert.equal(v.due, 1000, 'but only the net is owed to you');
  assert.equal(v.reverse_charge, true);
});

test('the reduced rate computes at 5%', () => {
  const v = invoiceVat({ net: 2000, ...chain, rate_key: 'reduced' });
  assert.equal(v.vat, 100);
  assert.equal(v.due, 2000);
});

test('pennies round the way money does', () => {
  const v = invoiceVat({ net: 333.33, ...chain, customer_vat_registered: false });
  assert.equal(v.vat, 66.67);
  assert.equal(v.gross, 400);
});

test('a nonsense amount is refused', () => {
  assert.throws(() => invoiceVat({ net: -5, ...chain }), /zero or more/);
  assert.throws(() => invoiceVat({ net: 'lots', ...chain }), /zero or more/);
});

/* ----------------------------------------------------------- the wording */

test('a reverse-charge invoice carries the words the law requires', () => {
  const v = invoiceVat({ net: 1000, ...chain });
  assert.match(v.notice, /reverse charge/i, 'the phrase "reverse charge" must appear');
  assert.match(v.notice, /55A/, 'and HMRC\'s own example cites the section');
  assert.match(v.notice, /£200\.00/, 'with the VAT amount');
  assert.match(v.notice, /HMRC/, 'and who it goes to');
  assert.ok(v.must_show.length >= 3);
});

test('the VAT line says it is shown rather than charged', () => {
  const v = invoiceVat({ net: 1000, ...chain });
  assert.match(v.vat_line, /not charged by us/i);
});

test('a normal invoice has a plain VAT line and no notice', () => {
  const v = invoiceVat({ net: 1000, ...chain, customer_vat_registered: false });
  assert.equal(v.notice, null);
  assert.match(v.vat_line, /VAT at 20% — £200\.00/);
});

test('an invoice with no VAT says nothing about VAT', () => {
  const v = invoiceVat({ net: 1000, ...chain, we_are_vat_registered: false });
  assert.equal(v.notice, null);
  assert.equal(v.vat_line, null);
});

/* ---------------------------------------------------------- the blockers */

test('a VAT invoice without your VAT number is not valid, and says so', () => {
  const missing = invoiceBlockers({ treatment: 'normal', vat_number: null });
  assert.equal(missing.length, 1);
  assert.match(missing[0], /your VAT registration number/i);
});

test('reverse-charging someone whose VAT number you do not hold is flagged', () => {
  const missing = invoiceBlockers({
    treatment: 'reverse_charge', vat_number: 'GB123456789', customer_vat_number: null,
  });
  assert.match(missing.join('; '), /customer's VAT number/i);
});

test('a complete invoice is not flagged', () => {
  assert.deepEqual(invoiceBlockers({
    treatment: 'reverse_charge', vat_number: 'GB123456789', customer_vat_number: 'GB987654321',
  }), []);
});

test('a non-VAT invoice needs no VAT number', () => {
  assert.deepEqual(invoiceBlockers({ treatment: 'none', vat_number: null }), []);
});

/* ------------------------------------------------------- the VAT number */

test('a VAT number is tidied into one shape', () => {
  assert.deepEqual(normaliseVatNumber('123456789'), { ok: true, value: 'GB123456789' });
  assert.deepEqual(normaliseVatNumber('GB 123 4567 89'), { ok: true, value: 'GB123456789' });
  assert.deepEqual(normaliseVatNumber('gb123456789'), { ok: true, value: 'GB123456789' });
  // Branch traders have twelve digits.
  assert.deepEqual(normaliseVatNumber('GB123456789001'), { ok: true, value: 'GB123456789001' });
});

test('and an empty one is allowed through, because it is a separate problem', () => {
  assert.deepEqual(normaliseVatNumber(''), { ok: true, value: null });
  assert.deepEqual(normaliseVatNumber(null), { ok: true, value: null });
});

test('a typo is caught with advice rather than a code', () => {
  const bad = normaliseVatNumber('12345');
  assert.equal(bad.ok, false);
  assert.match(bad.error, /nine digits/i);
  assert.equal(normaliseVatNumber('not a number').ok, false);
});

/* ------------------------------------------------------------ the table */

test('every rate has a rate, a label, an explanation and a reverse-charge flag', () => {
  for (const k of VAT_RATE_KEYS) {
    const r = VAT_RATES[k];
    assert.equal(typeof r.rate, 'number', k);
    assert.ok(r.rate >= 0 && r.rate <= 1, k);
    assert.ok(r.label && r.blurb, k);
    assert.equal(typeof r.reverse_chargeable, 'boolean', k);
  }
  // The two that carry VAT are the two that can be reverse-charged.
  assert.equal(VAT_RATES.standard.reverse_chargeable, true);
  assert.equal(VAT_RATES.reduced.reverse_chargeable, true);
  assert.equal(VAT_RATES.zero.reverse_chargeable, false);
  assert.equal(VAT_RATES.exempt.reverse_chargeable, false);
});

test('every reason for not reverse-charging reads as a sentence', () => {
  for (const [k, v] of Object.entries(END_USER_REASONS)) {
    assert.ok(v.length > 15, `${k} should explain itself`);
  }
});
