/* ------------------------------------------------------------------------- *
 * GENERATED FILE — DO NOT EDIT.
 * Built by worker/scripts/build-generated.mjs from worker/src/vat-return.js.
 * Edit the source and run: npm run build:generated
 * ------------------------------------------------------------------------- */

/**
 * The VAT return, as far as this app can honestly fill it in.
 *
 * ## What this is not
 *
 * It does not file anything. Under Making Tax Digital a VAT-registered
 * business must keep digital records and submit through compatible software
 * with digital links between the pieces. This is not that, and pretending
 * otherwise would be worse than useless. What it does is add up what the app
 * knows and show it box by box, so the figures can be checked against the
 * books and entered — and so the two that are easy to get wrong are right.
 *
 * It also cannot see most of what goes in boxes 4 and 7. The app records what
 * you invoice and what you pay subcontractors; it does not record materials,
 * plant hire, fuel, insurance or the van. Those are real input tax and real
 * purchases, and they are missing here. The summary says so rather than
 * presenting a total that looks complete.
 *
 * ## The two asymmetries that matter
 *
 * The domestic reverse charge lands differently on each side, and this is
 * where returns go wrong:
 *
 *   **A reverse-charge sale.** You charge no VAT, so there is nothing for
 *   box 1. The net value goes in box 6 and nowhere else. Putting output tax in
 *   box 1 for a sale you reverse-charged declares VAT that is your customer's
 *   to declare.
 *
 *   **A reverse-charge purchase.** You account for the VAT your subcontractor
 *   did not charge: it goes in box 1 as output tax, and comes back in box 4 as
 *   input tax if you can recover it. The net goes in box 7 — and explicitly
 *   *not* in box 6, which is sales.
 *
 * Verified against VAT Notice 700/12 and Notice 735 on REVIEWED.
 */

import { money } from './pricing.js';

export const REVIEWED = '2026-12-08';

/**
 * Which months a VAT quarter ends in.
 *
 * HMRC allocates a stagger when you register; it is on your VAT certificate
 * and in your online account. Monthly is also allowed, usually for businesses
 * that are regularly in repayment.
 */
export const VAT_SCHEMES = {
  stagger_1: { label: 'Quarterly, ending Mar / Jun / Sep / Dec', months: 3, offset: 0 },
  stagger_2: { label: 'Quarterly, ending Apr / Jul / Oct / Jan', months: 3, offset: 1 },
  stagger_3: { label: 'Quarterly, ending May / Aug / Nov / Feb', months: 3, offset: 2 },
  monthly: { label: 'Monthly', months: 1, offset: 0 },
};

export const VAT_SCHEME_KEYS = Object.keys(VAT_SCHEMES);

const pad = (n) => String(n).padStart(2, '0');
const iso = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];

/**
 * The VAT period containing a date, and the deadline that follows from it.
 *
 * Return and payment are both due one calendar month and seven days after the
 * period ends — the same date for each, which is worth saying on the screen
 * because people remember one and miss the other.
 */
export function vatPeriodFor(date, schemeKey = 'stagger_1') {
  const scheme = VAT_SCHEMES[schemeKey];
  if (!scheme) throw new Error(`Unknown VAT scheme: ${schemeKey}`);
  const d = String(date).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(`${d}T00:00:00Z`))) {
    throw new Error(`Not a date: ${JSON.stringify(date)}`);
  }
  const [y, m] = d.split('-').map(Number);

  // Which period of the year this month falls in, counting from the stagger.
  const { months, offset } = scheme;
  const index = Math.floor(((m - 1) - offset + 12) % 12 / months);
  let startMonth = offset + index * months + 1;
  let startYear = y;
  if (startMonth > 12) { startMonth -= 12; }
  // A stagger can start the period in the previous calendar year.
  if (m < startMonth) { startYear = y - 1; }

  let endMonth = startMonth + months - 1;
  let endYear = startYear;
  if (endMonth > 12) { endMonth -= 12; endYear += 1; }

  const start = iso(startYear, startMonth, 1);
  const end = iso(endYear, endMonth, lastDay(endYear, endMonth));

  // One calendar month and seven days after the period ends.
  //
  // A VAT period always ends on the last day of a month, so "one calendar
  // month later" is the last day of the following month, and seven days after
  // that is the 7th of the month after it: a quarter ending 30 June is due on
  // 7 August, not 6 August. Clamping to the period's own month length — which
  // this did at first — loses a day whenever the period ends on a 30th.
  let dueMonth = endMonth + 2;
  let dueYear = endYear;
  while (dueMonth > 12) { dueMonth -= 12; dueYear += 1; }
  const due = iso(dueYear, dueMonth, 7);

  return {
    scheme: schemeKey,
    scheme_label: scheme.label,
    start,
    end,
    key: end,
    label: months === 1
      ? `${MONTHS[endMonth - 1]} ${endYear}`
      : `${MONTHS[startMonth - 1]} to ${MONTHS[endMonth - 1]} ${endYear}`,
    // For a dropdown on a phone, where the full label is cut off mid-year.
    short: months === 1
      ? `${MONTHS[endMonth - 1].slice(0, 3)} ${endYear}`
      : `${MONTHS[startMonth - 1].slice(0, 3)}–${MONTHS[endMonth - 1].slice(0, 3)} ${endYear}`,
    // Filing and payment share a date.
    due_by: due,
  };
}

/** The period before this one. */
export function previousVatPeriod(period) {
  const before = new Date(Date.parse(`${period.start}T00:00:00Z`) - 86400000)
    .toISOString().slice(0, 10);
  return vatPeriodFor(before, period.scheme);
}

const inPeriod = (date, p) => {
  const d = String(date || '').slice(0, 10);
  return d >= p.start && d <= p.end;
};

/**
 * Add up the boxes.
 *
 * @param {object} input
 * @param {Array}  input.invoices  with issued_on and a `vat` row
 * @param {Array}  input.purchases subcontractor payments: paid_on, gross,
 *                                 vat, vat_rate, reverse_charged
 * @param {object} input.period    from vatPeriodFor()
 * @param {string} input.today     ISO date, injected so deadlines are testable
 */
export function vatReturn({ invoices = [], purchases = [], period, today = null }) {
  // The tax point here is the invoice date. Cash accounting uses the payment
  // date instead, and this does not implement it — which the summary says.
  const sales = invoices.filter((i) => i.vat && inPeriod(i.issued_on, period)
    && i.status !== 'draft' && i.status !== 'void');
  const bought = purchases.filter((p) => inPeriod(p.paid_on, period));

  const sum = (rows, f) => money(rows.reduce((n, r) => n + (Number(f(r)) || 0), 0));

  // --- sales ---------------------------------------------------------------
  const normalSales = sales.filter((i) => i.vat.treatment === 'normal');
  const reverseSales = sales.filter((i) => i.vat.treatment === 'reverse_charge');
  const noVatSales = sales.filter((i) => i.vat.treatment === 'none');

  // Box 1 takes output tax on ordinary sales only. A sale you reverse-charged
  // has none: it is your customer's to declare.
  const outputOnSales = sum(normalSales, (i) => i.vat.vat);

  // --- purchases from subcontractors --------------------------------------
  const reversePurchases = bought.filter((p) => p.reverse_charged);
  const normalPurchases = bought.filter((p) => !p.reverse_charged);

  // The VAT the subcontractor did not charge, which you account for yourself.
  const selfAccounted = sum(reversePurchases, (p) => p.reverse_charge_vat);
  // ...and reclaim, if you can recover it.
  const inputOnReverse = selfAccounted;
  const inputOnNormal = sum(normalPurchases, (p) => p.vat);

  const box1 = money(outputOnSales + selfAccounted);
  const box2 = 0;                                   // no EU/NI data in this app
  const box3 = money(box1 + box2);
  const box4 = money(inputOnReverse + inputOnNormal);
  const box5 = money(Math.abs(box3 - box4));

  // Box 6 is sales excluding VAT, reverse-charge sales included. Purchases
  // you reverse-charged do NOT belong here, however tempting the symmetry.
  const box6 = money(
    sum(normalSales, (i) => i.vat.net)
    + sum(reverseSales, (i) => i.vat.net)
    + sum(noVatSales, (i) => i.vat.net),
  );
  const box7 = money(sum(bought, (p) => p.net_excluding_vat));

  return {
    period,
    boxes: {
      1: { value: box1, label: 'VAT due on sales and other outputs' },
      2: { value: box2, label: 'VAT due on acquisitions from Northern Ireland' },
      3: { value: box3, label: 'Total VAT due (boxes 1 and 2)' },
      4: { value: box4, label: 'VAT reclaimed on purchases and other inputs' },
      5: { value: box5, label: box3 >= box4 ? 'Net VAT to pay HMRC' : 'Net VAT to reclaim from HMRC' },
      6: { value: box6, label: 'Total value of sales, excluding VAT' },
      7: { value: box7, label: 'Total value of purchases, excluding VAT' },
      8: { value: 0, label: 'Total value of dispatches to Northern Ireland' },
      9: { value: 0, label: 'Total value of acquisitions from Northern Ireland' },
    },
    owes_hmrc: box3 >= box4,
    // How each figure was arrived at, so it can be checked rather than trusted.
    workings: {
      output_tax_on_sales: outputOnSales,
      output_tax_self_accounted: selfAccounted,
      input_tax_reclaimed_on_reverse_charge: inputOnReverse,
      input_tax_on_other_purchases: inputOnNormal,
      sales_normal: normalSales.length,
      sales_reverse_charged: reverseSales.length,
      sales_no_vat: noVatSales.length,
      purchases_reverse_charged: reversePurchases.length,
      purchases_normal: normalPurchases.length,
    },
    counts: { invoices: sales.length, purchases: bought.length },
    deadline: today ? deadline(period.due_by, today) : null,
    /**
     * What is not in these figures.
     *
     * Stated every time, because a total that looks complete and is not is
     * the most dangerous thing this screen could produce.
     */
    not_included: [
      'Materials, plant hire, fuel, tools, insurance, the van — the app does not '
        + 'record purchases other than payments to subcontractors, so boxes 4 and 7 '
        + 'are understated, usually by a lot.',
      'Anything invoiced or bought outside this app.',
      'Goods moved to or from Northern Ireland (boxes 2, 8 and 9 are zero here).',
      'Any adjustment, correction, bad debt relief or partial exemption.',
    ],
    assumptions: [
      'Sales are counted by invoice date, not payment date. If you are on cash '
        + 'accounting, these figures are on the wrong basis for you.',
      'Draft and void invoices are left out; everything else is counted.',
    ],
  };
}

function deadline(dueBy, today) {
  const days = Math.round(
    (Date.parse(`${dueBy}T00:00:00Z`) - Date.parse(`${String(today).slice(0, 10)}T00:00:00Z`)) / 86400000,
  );
  return {
    due_by: dueBy,
    days_remaining: days,
    overdue: days < 0,
    days_overdue: days < 0 ? -days : 0,
    due_soon: days >= 0 && days <= 14,
  };
}
