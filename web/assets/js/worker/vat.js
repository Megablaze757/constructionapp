/* ------------------------------------------------------------------------- *
 * GENERATED FILE — DO NOT EDIT.
 * Built by worker/scripts/build-generated.mjs from worker/src/vat.js.
 * Edit the source and run: npm run build:generated
 * ------------------------------------------------------------------------- */

/**
 * VAT, and the one piece of it that catches builders out.
 *
 * Since March 2021 most construction work billed to another building business
 * falls under the **domestic reverse charge**: you do not charge VAT, you say
 * on the invoice that the customer must account for it, and the customer pays
 * it to HMRC themselves. Get it wrong in one direction and you have charged VAT
 * you had no business charging and your customer cannot reclaim it. Get it
 * wrong in the other and you have under-declared.
 *
 * It is a decision with five inputs and no room for a shrug, so it is made in
 * one place, with its reasoning attached, and the reasoning goes on the screen.
 *
 * ## The decision
 *
 * In order, because the order matters:
 *
 *   1. **Not VAT registered** → no VAT on anything. Nothing else applies.
 *   2. **Zero-rated work** (a qualifying new dwelling) → 0%, and explicitly
 *      *not* reverse charge: s55A excludes it, because there is no VAT to
 *      account for.
 *   3. **Customer is not VAT registered** (a homeowner, most domestic work)
 *      → charge VAT normally.
 *   4. **Customer is an end user or intermediary and has said so in writing**
 *      → charge VAT normally. The notification must be in writing; the customer
 *      is never obliged to give one, and without one you apply the charge.
 *   5. **Otherwise**, for standard or reduced-rated construction between two
 *      VAT-registered businesses in the CIS chain → **reverse charge**.
 *
 * ## What this module will not do
 *
 * It will not decide whether the work is zero-rated, reduced-rated or standard.
 * That turns on what the building is and what is being done to it — a new
 * self-contained dwelling, a conversion that changes the number of dwellings, a
 * property empty over two years — and it is not inferable from a quote. The
 * owner says which, the answer is recorded with the invoice, and the invoice
 * says what it was based on.
 *
 * Rules checked against HMRC's VAT reverse charge technical guide and the
 * VATREVCON manual on the date in REVIEWED. They move; this records when.
 */

import { money } from './pricing.js';

export const REVIEWED = '2026-12-07';

/**
 * The rates, and what each is for.
 *
 * Deliberately not a bare list of numbers: the owner is choosing a kind of job,
 * and the wrong choice here is the expensive one.
 */
export const VAT_RATES = {
  standard: {
    rate: 0.20,
    label: 'Standard — 20%',
    blurb: 'Most repairs, maintenance, extensions and commercial work.',
    reverse_chargeable: true,
  },
  reduced: {
    rate: 0.05,
    label: 'Reduced — 5%',
    blurb: 'Some conversions that change the number of dwellings, and homes empty over two years. '
      + 'Check it qualifies before using it.',
    reverse_chargeable: true,
  },
  zero: {
    rate: 0,
    label: 'Zero-rated — 0%',
    blurb: 'Building a qualifying new house or flat. Not an annexe, and not most renovations.',
    // Excluded from the reverse charge by s55A: there is no VAT to account for.
    reverse_chargeable: false,
  },
  exempt: {
    rate: 0,
    label: 'Outside VAT',
    blurb: 'Work that is not a taxable supply at all. Rare — if unsure, it is not this.',
    reverse_chargeable: false,
  },
};

export const VAT_RATE_KEYS = Object.keys(VAT_RATES);

/** Why the customer is not reverse-charged. The invoice has to be able to say. */
export const END_USER_REASONS = {
  end_user: 'They told us in writing they are an end user',
  intermediary: 'They told us in writing they are an intermediary supplier',
  not_vat_registered: 'They are not VAT registered',
  not_cis: 'The work is not within the Construction Industry Scheme',
  disregard_5pct: 'Agreed at the start of the contract to disregard it (5% or less of the contract)',
};

/**
 * Decide how one invoice is treated, and say why.
 *
 * @param {object} p
 * @param {boolean} p.we_are_vat_registered
 * @param {string}  p.rate_key                a key of VAT_RATES
 * @param {boolean} p.customer_vat_registered
 * @param {boolean} p.customer_cis_registered
 * @param {string|null} p.not_reverse_charge_reason  a key of END_USER_REASONS,
 *        set when the customer has taken themselves out of the charge
 */
export function decideTreatment({
  we_are_vat_registered: registered = false,
  rate_key: rateKey = 'standard',
  customer_vat_registered: customerVat = false,
  customer_cis_registered: customerCis = false,
  not_reverse_charge_reason: exemption = null,
} = {}) {
  const spec = VAT_RATES[rateKey];
  if (!spec) throw new Error(`Unknown VAT rate: ${rateKey}`);
  if (exemption && !END_USER_REASONS[exemption]) {
    throw new Error(`Unknown reason for not reverse-charging: ${exemption}`);
  }

  const decision = (treatment, rate, because) => ({
    treatment, rate, rate_key: rateKey, rate_label: spec.label, because,
  });

  // 1. Not registered: there is no VAT to charge and none to reverse.
  if (!registered) {
    return decision('none', 0,
      'You are not VAT registered, so there is no VAT on this invoice.');
  }

  // 2. Zero-rated work is outside the reverse charge, not merely 0% within it.
  if (!spec.reverse_chargeable) {
    return decision('normal', spec.rate,
      `${spec.label}. Zero-rated and outside-the-scope work is excluded from the reverse charge, `
      + 'because there is no VAT for the customer to account for.');
  }

  // 3. A customer who is not VAT registered cannot account for the VAT.
  if (!customerVat) {
    return decision('normal', spec.rate,
      'Your customer is not VAT registered, so you charge VAT in the normal way. '
      + 'This is most domestic work.');
  }

  // 4. They took themselves out of it, in writing.
  if (exemption) {
    return decision('normal', spec.rate,
      `${END_USER_REASONS[exemption]}, so you charge VAT in the normal way.`);
  }

  // The scheme follows the CIS chain. A VAT-registered customer outside CIS is
  // not in it.
  if (!customerCis) {
    return decision('normal', spec.rate,
      'Your customer is VAT registered but not reported under CIS, so the reverse charge '
      + 'does not apply and you charge VAT in the normal way.');
  }

  // 5. Everything left is the reverse charge.
  return decision('reverse_charge', spec.rate,
    `${spec.label} construction work for a VAT-registered business in the CIS chain, `
    + 'who has not told you in writing that they are an end user. '
    + 'You do not charge the VAT; they account for it.');
}

/**
 * The money on the invoice.
 *
 * `due` is the figure that is chased, and it is the one that differs: under the
 * reverse charge the customer pays the net and settles the VAT with HMRC
 * themselves, so chasing them for the gross would be chasing money they do not
 * owe you.
 */
export function invoiceVat({ net, ...decisionInput }) {
  const amount = Number(net);
  if (!Number.isFinite(amount) || amount < 0) {
    throw new Error(`The amount before VAT must be a number of pounds, zero or more — got ${JSON.stringify(net)}`);
  }
  const d = decideTreatment(decisionInput);
  const netAmount = money(amount);
  const vat = money(netAmount * d.rate);

  return {
    ...d,
    net: netAmount,
    vat,
    gross: money(netAmount + vat),
    // Under the reverse charge the VAT is shown but not charged, so what they
    // owe you is the net.
    due: d.treatment === 'reverse_charge' ? netAmount : money(netAmount + vat),
    reverse_charge: d.treatment === 'reverse_charge',
    ...wording({ ...d, net: netAmount, vat }),
  };
}

/**
 * What the invoice must say.
 *
 * The law requires the words "reverse charge" to appear; the exact phrasing is
 * not prescribed, and HMRC's own examples include the section reference and a
 * plain statement of who pays. Both are given, because a customer's bookkeeper
 * reads the first and the customer reads the second.
 */
function wording(d) {
  if (d.treatment === 'reverse_charge') {
    return {
      notice: 'Reverse charge: VAT Act 1994 Section 55A applies. '
        + `Customer to pay the VAT of £${d.vat.toFixed(2)} directly to HMRC.`,
      // Shown as a line on the invoice: the rate and the amount appear, but as
      // information, not as a charge.
      vat_line: `VAT at ${Math.round(d.rate * 100)}% — £${d.vat.toFixed(2)} — reverse charge, not charged by us`,
      must_show: [
        'The words "reverse charge"',
        'The VAT rate or the VAT amount, shown but not charged',
        'A statement that the customer must account for the VAT',
      ],
    };
  }
  if (d.treatment === 'none') {
    return { notice: null, vat_line: null, must_show: [] };
  }
  return {
    notice: null,
    vat_line: `VAT at ${Math.round(d.rate * 100)}% — £${d.vat.toFixed(2)}`,
    must_show: [],
  };
}

/**
 * What is missing before this invoice can go out.
 *
 * A VAT invoice has to carry your VAT number. An invoice that says "reverse
 * charge" without one is not a valid VAT invoice, and the customer's
 * accountant will send it back.
 */
export function invoiceBlockers({ treatment, vat_number: vatNumber, customer_vat_number: customerVat }) {
  const missing = [];
  if (treatment !== 'none' && !vatNumber) {
    missing.push('your VAT registration number — a VAT invoice is not valid without it');
  }
  if (treatment === 'reverse_charge' && !customerVat) {
    missing.push("your customer's VAT number — you should hold it, and check it, before reverse-charging them");
  }
  return missing;
}

/**
 * A UK VAT number, loosely.
 *
 * Nine digits, optionally with a GB prefix and the spaces people type. Branch
 * and government formats exist and are not rejected here: this catches a
 * typo, it does not pretend to validate against HMRC.
 */
export function normaliseVatNumber(input) {
  const raw = String(input || '').toUpperCase().replace(/[\s.-]/g, '');
  if (!raw) return { ok: true, value: null };
  const m = /^(?:GB)?(\d{9}(?:\d{3})?)$/.exec(raw);
  if (!m) {
    return {
      ok: false,
      error: 'A UK VAT number is nine digits, sometimes written with GB in front. '
        + 'Check it against their invoice or letterhead.',
    };
  }
  return { ok: true, value: `GB${m[1]}` };
}
