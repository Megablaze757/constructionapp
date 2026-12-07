/**
 * VAT, and the domestic reverse charge.
 *
 * The mistakes here are symmetrical and both expensive: charge VAT on work that
 * should have been reverse-charged and your customer cannot reclaim it;
 * reverse-charge work that should have been charged and you have under-declared.
 *
 * So this walks the same £1,000 of work through the cases that differ, and
 * checks the one consequence that reaches the bank: under the reverse charge
 * the customer owes you the net, because they pay the VAT to HMRC themselves.
 * An app that chases them for the gross is chasing money they do not owe.
 */

import {
  WEB, SHOTS, step, ok, check, openBrowser, ownerPage, reportConsole, failureCount,
} from './lib.mjs';

/** Raise an invoice through the dialog and return what the screen said. */
async function raise(page, { client, net, customerVat = false, customerCis = false, rate = 'standard', reason = '', vatNumber = '' }) {
  await page.click('#add-btn');
  await page.waitForSelector('#invoice-dialog[open]');
  await page.fill('#i-client', client);
  await page.fill('#i-amount', String(net));
  if (rate !== 'standard') await page.selectOption('#i-rate', rate);
  if (customerVat) {
    await page.check('#i-customer-vat');
    await page.waitForTimeout(250);
    if (customerCis) await page.check('#i-customer-cis');
    if (vatNumber) await page.fill('#i-customer-vatno', vatNumber);
  }
  await page.waitForTimeout(400);
  if (reason) { await page.selectOption('#i-reason', reason); await page.waitForTimeout(300); }
  const preview = (await page.textContent('#i-vat-preview')).replace(/\s+/g, ' ').trim();
  await page.click('#invoice-dialog button[value="save"]');
  await page.waitForTimeout(2200);
  return { preview, banner: (await page.textContent('#banner')).replace(/\s+/g, ' ').trim() };
}

export default async function run() {
  const { browser, ctx, errors } = await openBrowser({ height: 1400 });
  const before = errors.length;
  const owner = await ownerPage(ctx, errors);

  step('With VAT off, it never comes up');
  await owner.goto(`${WEB}/cash.html`);
  await owner.waitForSelector('#vat-registered', { timeout: 20000 });
  await owner.waitForTimeout(1000);
  check(/no invoice carries VAT/i.test(await owner.textContent('#vat-note')),
    'a business that is not registered is not asked about it',
    'VAT was discussed with a business that is not registered');
  await owner.click('#add-btn');
  await owner.waitForSelector('#invoice-dialog[open]');
  check(await owner.locator('#i-vat-block').isHidden(),
    'and the invoice form does not ask', 'the VAT questions were asked anyway');
  await owner.click('#invoice-dialog button[value="cancel"]');

  step('Turn it on');
  await owner.check('#vat-registered');
  await owner.fill('#vat-number', 'GB 123 4567 89');
  await owner.click('#save-vat');
  await owner.waitForTimeout(1800);
  check((await owner.inputValue('#vat-number')) === 'GB123456789',
    'the VAT number is tidied into one shape, so it reads the same on every invoice',
    `left as typed: ${await owner.inputValue('#vat-number')}`);

  /* ------------------------------------------------- the cases that differ */

  step('A homeowner is charged VAT in the normal way');
  const domestic = await raise(owner, { client: 'Mrs Higgins', net: 1000 });
  check(/£1,200/.test(domestic.preview), `shown before saving: ${domestic.preview}`,
    `the preview did not add 20%: ${domestic.preview}`);

  step('Subcontracting to another builder is reverse-charged');
  const chain = await raise(owner, {
    client: 'Barratt Homes', net: 1000, customerVat: true, customerCis: true, vatNumber: 'GB987654321',
  });
  check(/reverse charge/i.test(chain.preview) && /£1,000/.test(chain.preview),
    `shown before saving: ${chain.preview}`,
    `the preview did not reverse-charge: ${chain.preview}`);
  check(/55A|reverse charge/i.test(chain.banner),
    'and confirmed afterwards, with the reason',
    `nothing said what was decided: ${chain.banner.slice(0, 120)}`);

  step('An end user who has said so in writing is charged normally');
  const endUser = await raise(owner, {
    client: 'Tesco Stores', net: 1000, customerVat: true, customerCis: true,
    vatNumber: 'GB987654321', reason: 'end_user',
  });
  check(/£1,200/.test(endUser.preview),
    'the written notification takes them out of the charge',
    `still reverse-charged: ${endUser.preview}`);

  step('Zero-rated new build is excluded from the reverse charge, not zero within it');
  // The trap: every other condition is met. s55A still excludes it, because
  // there is no VAT for the customer to account for.
  await owner.click('#add-btn');
  await owner.waitForSelector('#invoice-dialog[open]');
  await owner.fill('#i-client', 'Barratt Homes');
  await owner.fill('#i-amount', '1000');
  await owner.check('#i-customer-vat');
  await owner.waitForTimeout(250);
  await owner.check('#i-customer-cis');
  await owner.selectOption('#i-rate', 'zero');
  await owner.waitForTimeout(500);
  check(await owner.locator('#i-reason-row').isHidden(),
    'it stops asking about end users, because the question no longer applies',
    'it asked about end-user status on zero-rated work');
  check(/No VAT/i.test(await owner.textContent('#i-vat-preview')),
    'and shows no VAT rather than a reverse charge of nothing',
    `preview: ${await owner.textContent('#i-vat-preview')}`);
  await owner.click('#invoice-dialog button[value="cancel"]');

  step('The reduced rate, unlike the zero rate, IS reverse-charged');
  const reduced = await raise(owner, {
    client: 'Barratt Homes', net: 2000, customerVat: true, customerCis: true,
    rate: 'reduced', vatNumber: 'GB987654321',
  });
  check(/reverse charge/i.test(reduced.preview) && /£100/.test(reduced.preview),
    `5% is reverse-charged at £100: ${reduced.preview}`,
    `the reduced rate was not reverse-charged: ${reduced.preview}`);

  /* ------------------------------------------------ what reaches the bank */

  step('Cash chases what is owed, which is not the same as what was invoiced');
  await owner.goto(`${WEB}/cash.html`);
  await owner.waitForSelector('#invoices .line', { timeout: 20000 });
  await owner.waitForTimeout(1200);

  const rows = (await owner.textContent('#invoices')).replace(/\s+/g, ' ');
  check(/reverse charge/i.test(rows), 'a reverse-charged invoice is marked as one in the list',
    'nothing in the list distinguished it');
  check(/for them to account for/i.test(rows),
    'and says the VAT is theirs to account for, not money you are owed',
    `the list did not explain the net figure: ${rows.slice(0, 160)}`);

  // 1,200 + 1,000 + 1,200 + 2,000 = 5,400. If the reverse-charged ones were
  // chased for their gross it would read 5,700, and the business would spend
  // the year chasing £300 nobody owes it.
  const owed = await owner.evaluate(() => {
    const el = [...document.querySelectorAll('#summary .total-row')]
      .find((r) => /owed to you/i.test(r.textContent));
    return el ? el.textContent.replace(/\s+/g, ' ') : '';
  });
  check(/5,400/.test(owed), `the total owed is the net of the reverse-charged ones: ${owed.trim()}`,
    `expected £5,400 owed, got: ${owed.trim()}`);
  await owner.screenshot({ path: `${SHOTS}/vat-cash.png`, fullPage: true });

  /* -------------------------------------------------------- the blockers */

  step('A VAT invoice without your VAT number cannot go out');
  await owner.evaluate(async () => {
    await fetch(`${window.BUILDEROS_CONFIG.apiBase}/api/settings`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${localStorage.getItem('builderos.ownerToken')}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ vat_number: '' }),
    });
  });
  const refused = await owner.evaluate(async () => {
    const res = await fetch(`${window.BUILDEROS_CONFIG.apiBase}/api/invoices`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${localStorage.getItem('builderos.ownerToken')}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ client_name: 'Anyone', net: 500, status: 'sent' }),
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  });
  check(refused.status === 400, 'sending it is refused', `it was accepted: ${refused.status}`);
  check(/VAT registration number/i.test(refused.body.error || ''),
    'and the refusal names what is missing',
    `unhelpful refusal: ${refused.body.error}`);

  step('Console');
  reportConsole(errors, before);

  await browser.close();
  return failureCount();
}
