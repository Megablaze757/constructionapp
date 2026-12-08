/**
 * The VAT return summary.
 *
 * Two things are being checked, and the first matters more than the numbers.
 *
 * **That it does not look like a VAT return.** Under Making Tax Digital a
 * return is filed through compatible software with digital links to HMRC.
 * This is not that, cannot be that, and a screen that let somebody believe
 * otherwise would be worse than no screen. The warning comes before the
 * figures, and the figures say what they are missing.
 *
 * **That the reverse charge lands on the right side.** A reverse-charge sale
 * puts nothing in box 1 and its net in box 6. A reverse-charge purchase puts
 * VAT in box 1 and box 4, its net in box 7, and nothing in box 6. They are
 * mirror images and both are easy to get backwards.
 */

import {
  WEB, API, TOKEN, SHOTS, step, ok, check, openBrowser, ownerPage, reportConsole, failureCount,
} from './lib.mjs';

const owner = (path, body, method = 'POST') => fetch(`${API}${path}`, {
  method,
  headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
}).then((r) => r.json());

/** Read one box off the screen. */
async function box(page, n) {
  return page.evaluate((num) => {
    const row = [...document.querySelectorAll('#boxes .total-row')]
      .find((r) => r.textContent.trim().startsWith(`Box ${num} `));
    return row ? row.querySelector('.value').textContent.trim() : null;
  }, n);
}

export default async function run() {
  const { browser, ctx, errors } = await openBrowser({ height: 1600 });
  const before = errors.length;
  const page = await ownerPage(ctx, errors);

  step('Set the business up as VAT registered, on the usual quarters');
  await owner('/api/settings', {
    vat_registered: '1', vat_number: 'GB123456789', vat_scheme: 'stagger_1',
  }, 'PATCH');

  const today = new Date().toISOString().slice(0, 10);

  // £5,000 reverse-charged out, £2,000 to a homeowner, £1,500 in from a sub
  // who reverse-charged us.
  await owner('/api/invoices', {
    client_name: 'Barratt Homes', net: 5000, status: 'sent',
    customer_vat_registered: true, customer_cis_registered: true, customer_vat_number: 'GB987654321',
  });
  await owner('/api/invoices', { client_name: 'Mrs Higgins', net: 2000, status: 'sent' });
  await owner('/api/cis/people/per_seed_dave', {
    cis_status: 'net', utr: '1234567890', vat_registered: true,
  }, 'PATCH');
  await owner('/api/cis/payments', { person_id: 'per_seed_dave', paid_on: today, gross: 1500 });

  step('It says what it is before it says anything else');
  await page.goto(`${WEB}/vat.html`);
  await page.waitForSelector('#boxes .total-row', { timeout: 25000 });
  await page.waitForTimeout(1000);

  const warning = (await page.textContent('#cannot-file')).replace(/\s+/g, ' ');
  check(/not a VAT return and cannot file one/i.test(warning),
    'the first thing on the screen is that it cannot file',
    `the warning did not say so: ${warning.slice(0, 100)}`);
  check(/Making Tax Digital/i.test(warning), 'and why',
    'nothing explained why it cannot file');
  const order = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('.card')];
    return {
      warning: cards.findIndex((c) => c.querySelector('#cannot-file')),
      boxes: cards.findIndex((c) => c.querySelector('#boxes')),
    };
  });
  check(order.warning < order.boxes, 'and it comes before the figures, not after them',
    'the figures were shown before the warning');

  step('A reverse-charge SALE puts nothing in box 1');
  // Box 1 has two sources, so reading it alone cannot prove this. The sales
  // half is £400 — 20% of the £2,000 homeowner invoice — and the £5,000
  // reverse-charged sale contributes nothing to it, because that £1,000 is
  // Barratt's to declare. The workings separate the two for exactly this
  // reason, so that is where the claim is checked.
  const salesHalf = await page.evaluate(() => {
    const row = [...document.querySelectorAll('#workings .total-row')]
      .find((r) => /charged on ordinary sales/i.test(r.textContent));
    return row ? row.querySelector('.value').textContent.trim() : null;
  });
  check(salesHalf === '£400',
    `only the ordinary sale produces output tax: ${salesHalf}, not £1,400`,
    `the sales half of box 1 was ${salesHalf} — the reverse-charged sale leaked into it`);
  check((await box(page, 6)) === '£7,000',
    'but its value is still in box 6, with the ordinary sale',
    `box 6 was ${await box(page, 6)}, expected £7,000`);

  step('A reverse-charge PURCHASE puts VAT in boxes 1 and 4, and its net in 7');
  // The sub payment is £1,500 at 20%, so £300 self-accounted on top of the
  // £400 from sales.
  const b1 = await box(page, 1);
  check(b1 === '£700', `box 1 is £700: £400 charged on sales, £300 self-accounted: ${b1}`,
    `box 1 was ${b1}, expected £700`);
  check((await box(page, 4)) === '£300', 'and the same £300 comes back in box 4',
    `box 4 was ${await box(page, 4)}`);
  check((await box(page, 7)) === '£1,500', 'with the net in box 7',
    `box 7 was ${await box(page, 7)}`);
  check((await box(page, 6)) === '£7,000',
    'and emphatically not in box 6, which is sales',
    `box 6 was ${await box(page, 6)} — a purchase was counted as a sale`);

  step('The rest of the boxes follow');
  check((await box(page, 3)) === '£700', 'box 3 is box 1 plus box 2', `box 3: ${await box(page, 3)}`);
  check((await box(page, 5)) === '£400', 'box 5 is what is owed: £700 less £300',
    `box 5: ${await box(page, 5)}`);
  for (const n of [2, 8, 9]) {
    check((await box(page, n)) === '£0', `box ${n} is zero — no Northern Ireland data`,
      `box ${n} was ${await box(page, n)}`);
  }

  step('It shows where box 1 came from, because two things feed it');
  const workings = (await page.textContent('#workings')).replace(/\s+/g, ' ');
  check(/charged on ordinary sales/i.test(workings) && /self|account for on reverse-charged/i.test(workings),
    'the two halves of box 1 are separated',
    `workings did not separate them: ${workings.slice(0, 140)}`);
  check(/customer's to declare/i.test(workings),
    'and it says whose the reverse-charged VAT is',
    'nothing explained why the reverse-charged sales are absent from box 1');

  step('It is loud about what it cannot see');
  const gaps = (await page.textContent('#gaps')).replace(/\s+/g, ' ');
  check(/materials/i.test(gaps) && /understated/i.test(gaps),
    'it says boxes 4 and 7 are understated, and why',
    `the gaps were not stated: ${gaps.slice(0, 140)}`);
  check(/cash accounting/i.test(gaps),
    'and warns anyone on cash accounting that this is the wrong basis',
    'no warning about cash accounting');
  await page.screenshot({ path: `${SHOTS}/vat-return.png`, fullPage: true });

  step('The deadline is the same date for the return and the money');
  const deadline = (await page.textContent('#deadline')).replace(/\s+/g, ' ');
  check(/Return and payment both due/i.test(deadline),
    'said once, for both', `deadline card: ${deadline.slice(0, 90)}`);
  check(/one calendar month and seven days/i.test(deadline),
    'with the rule it comes from', 'the rule was not given');

  step('An empty quarter is a nil return, not a broken screen');
  await page.selectOption('#period', { index: 2 });
  await page.waitForTimeout(1500);
  check((await box(page, 5)) === '£0', 'all zeroes',
    `an empty period gave box 5 = ${await box(page, 5)}`);
  check(/not a VAT return/i.test(await page.textContent('#cannot-file')),
    'and still says what it is', 'the warning disappeared on an empty period');

  step('An office login can read it but cannot change the scheme');
  const made = await owner('/api/users', { name: 'Office VAT', role: 'office' });
  const office = await browser.newContext({ viewport: { width: 420, height: 1600 } });
  const op = await office.newPage();
  await op.addInitScript((t) => localStorage.setItem('builderos.ownerToken', t), made.token);
  await op.goto(`${WEB}/vat.html`);
  await op.waitForSelector('#boxes .total-row', { timeout: 25000 });
  await op.waitForTimeout(800);
  check(await op.locator('#save-scheme').isHidden(),
    'the VAT scheme is not theirs to set',
    'an office login was offered the VAT scheme');
  const refused = await op.evaluate(async () => {
    const res = await fetch(`${window.BUILDEROS_CONFIG.apiBase}/api/settings`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${localStorage.getItem('builderos.ownerToken')}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ vat_scheme: 'monthly' }),
    });
    return res.status;
  });
  check(refused === 403, 'and the Worker refuses them too', `changing the scheme gave ${refused}`);
  await office.close();

  step('Console');
  reportConsole(errors, before);

  await browser.close();
  return failureCount();
}
