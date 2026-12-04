/**
 * The Construction Industry Scheme, end to end.
 *
 * The figures are checked against HMRC's own worked example rather than
 * against whatever the code happens to produce: £600 invoiced, £200 of
 * materials, 20% of the £400 labour, £80 deducted. If the screen disagrees
 * with CIS340 on CIS340's own numbers, the screen is wrong.
 *
 * It also covers the two things that make this paperwork rather than
 * arithmetic: the deadline, and what stops a return being filed.
 */

import {
  WEB, SHOTS, step, ok, check, openBrowser, ownerPage, signedIn, reportConsole, failureCount,
} from './lib.mjs';

export default async function run() {
  const { browser, ctx, errors } = await openBrowser({ height: 1400 });
  const before = errors.length;
  const owner = await ownerPage(ctx, errors);

  /* --------------------------------------------------- who is deducted what */

  step('It opens on the tax month that is actually running');
  await owner.goto(`${WEB}/cis.html`);
  await owner.waitForSelector('#people .line', { timeout: 20000 });

  // A tax month runs the 6th to the 5th, so for the first five days of a
  // calendar month the month in progress is the previous one. Picking a proxy
  // date inside the calendar month gets this wrong, silently, five days in
  // every thirty — and the screen then shows an empty return that looks
  // correct.
  const defaults = await owner.evaluate(() => {
    const sel = document.getElementById('month');
    return { value: sel.value, label: sel.options[sel.selectedIndex].textContent };
  });
  const todayIso = new Date().toISOString().slice(0, 10);
  const { start, end } = await owner.evaluate(async (v) => {
    const { taxMonthFor } = await import('./assets/js/worker/cis.js');
    return taxMonthFor(v);
  }, defaults.value);
  check(todayIso >= start && todayIso <= end,
    `today (${todayIso}) is inside the month it opened on (${start} to ${end})`,
    `it opened on ${start}–${end}, which does not contain today (${todayIso})`);

  step('Say what HMRC said when the subcontractor was verified');

  const assumed = await owner.textContent('#people');
  check(/not set — assuming 20%/.test(assumed),
    'an unset status is shown as an assumption, not as a fact',
    'a subcontractor nobody has verified was presented as settled');

  await owner.click('[data-status="per_seed_dave"]');
  await owner.waitForSelector('#status-dialog[open]');
  await owner.selectOption('#st-status', 'net');
  await owner.fill('#st-utr', '1234567890');
  await owner.check('#st-vat');
  await owner.click('#status-dialog button[value="save"]');
  await owner.waitForTimeout(1200);
  check(!/not set — assuming/.test(await owner.textContent('#people')),
    'once set, it stops being flagged', 'still flagged after being set');

  step('A UTR that is not ten digits is refused');
  await owner.click('[data-status="per_seed_dave"]');
  await owner.waitForSelector('#status-dialog[open]');
  await owner.fill('#st-utr', '12345');
  await owner.click('#status-dialog button[value="save"]');
  await owner.waitForSelector('.notice-bad', { timeout: 15000 });
  check(/ten digits/i.test(await owner.textContent('#banner')),
    'and says what a UTR looks like',
    `unhelpful: ${(await owner.textContent('#banner')).trim().slice(0, 90)}`);
  // Put it back.
  await owner.click('[data-status="per_seed_dave"]');
  await owner.waitForSelector('#status-dialog[open]');
  await owner.fill('#st-utr', '1234567890');
  await owner.click('#status-dialog button[value="save"]');
  await owner.waitForTimeout(1200);

  /* ------------------------------------------------------- HMRC's example */

  step("Record HMRC's own worked example and check our arithmetic against it");
  await owner.click('#add-payment-btn');
  await owner.waitForSelector('#payment-dialog[open]');
  await owner.selectOption('#pay-person', 'per_seed_dave');
  await owner.fill('#pay-gross', '600');
  await owner.fill('#pay-materials', '200');
  await owner.waitForTimeout(400);

  const preview = (await owner.textContent('#pay-preview')).replace(/\s+/g, ' ');
  check(/£400/.test(preview) && /20%/.test(preview) && /£80/.test(preview),
    `the deduction is shown before it is committed: ${preview.trim()}`,
    `the preview did not agree with CIS340: ${preview.trim()}`);
  check(/excluding VAT/i.test(await owner.textContent('#pay-materials-vat')),
    'and it says which way round VAT goes for a registered subcontractor',
    'no guidance on whether materials include VAT');

  step('A materials figure larger than the invoice is caught as it is typed');
  await owner.fill('#pay-materials', '900');
  await owner.waitForTimeout(300);
  check(/more than the invoice total/i.test(await owner.textContent('#pay-preview')),
    'it says so, and says the likely cause',
    'an impossible split was accepted without comment');
  await owner.fill('#pay-materials', '200');
  await owner.waitForTimeout(300);
  await owner.selectOption('#pay-evidence', 'receipts');
  await owner.click('#payment-dialog button[value="save"]');
  await owner.waitForTimeout(2000);

  const totals = (await owner.textContent('#return-totals')).replace(/\s+/g, ' ');
  check(/£400/.test(totals), 'the labour is the amount deducted from', `totals: ${totals.trim()}`);
  check(/£80/.test(totals), 'and £80 is owed to HMRC — CIS340 agrees', `totals: ${totals.trim()}`);
  await owner.screenshot({ path: `${SHOTS}/cis-return.png`, fullPage: true });

  /* ------------------------------------------------------------ deadlines */

  step('The deadline is the first thing on the screen');
  const deadline = (await owner.textContent('#deadline-card')).replace(/\s+/g, ' ');
  check(/Return to HMRC/.test(deadline) && /Statements to your subcontractors/.test(deadline),
    'both deadlines are named separately', `deadline card: ${deadline.trim().slice(0, 120)}`);
  check(/The money, paying online/.test(deadline),
    'and paying HMRC is its own date, because it is three days later',
    'the payment deadline was folded into the filing one');

  /* ------------------------------------------- what stops it being filed */

  step('A 30% subcontractor with nothing on file blocks the return, before the deadline');
  await owner.goto(`${WEB}/team.html`);
  await owner.waitForSelector('#add-btn', { timeout: 20000 });
  await owner.click('#add-btn');
  await owner.waitForSelector('#person-dialog[open]');
  await owner.fill('#p-name', 'Alan Reed');
  await owner.selectOption('#p-kind', 'subcontractor');
  await owner.click('#person-dialog button[value="save"]');
  await owner.waitForTimeout(1500);

  await owner.goto(`${WEB}/cis.html`);
  await owner.waitForSelector('#people .line', { timeout: 20000 });
  const alan = await owner.evaluate(() => {
    const row = [...document.querySelectorAll('#people .line')]
      .find((l) => l.textContent.includes('Alan Reed'));
    return row ? row.querySelector('[data-status]').dataset.status : null;
  });
  check(!!alan, 'the new subcontractor appears here too', 'a subcontractor was missing from CIS');

  await owner.click(`[data-status="${alan}"]`);
  await owner.waitForSelector('#status-dialog[open]');
  await owner.selectOption('#st-status', 'unregistered');
  await owner.click('#status-dialog button[value="save"]');
  await owner.waitForTimeout(1200);

  await owner.click('#add-payment-btn');
  await owner.waitForSelector('#payment-dialog[open]');
  await owner.selectOption('#pay-person', alan);
  await owner.fill('#pay-gross', '1000');
  await owner.waitForTimeout(400);
  check(/30%/.test(await owner.textContent('#pay-preview')),
    'an unverified subcontractor is deducted at 30%',
    `wrong rate: ${(await owner.textContent('#pay-preview')).trim()}`);
  await owner.click('#payment-dialog button[value="save"]');
  await owner.waitForTimeout(2000);

  await owner.waitForSelector('#blockers-card:not([hidden])', { timeout: 15000 });
  const blockers = (await owner.textContent('#blockers')).replace(/\s+/g, ' ');
  check(/no UTR/i.test(blockers), 'the missing UTR is named', `blockers: ${blockers.trim()}`);
  check(/verification number/i.test(blockers),
    'and so is the verification number a 30% deduction needs',
    `blockers: ${blockers.trim()}`);

  /* ----------------------------------------------------------- statement */

  step('The statement each subcontractor is owed');
  await owner.click('[data-statement="per_seed_dave"]');
  await owner.waitForSelector('#statement-dialog[open]');
  await owner.waitForTimeout(600);
  const statement = (await owner.textContent('#statement-body')).replace(/\s+/g, ' ');
  check(/1234567890/.test(statement), 'carries their UTR', `statement: ${statement.slice(0, 120)}`);
  check(/£80/.test(statement) && /£200/.test(statement),
    'and the deduction and materials HMRC requires on it',
    `statement: ${statement.slice(0, 160)}`);
  check(/employer reference/i.test(statement),
    'and says the employer reference is missing rather than printing a blank',
    'an incomplete statement was presented as finished');
  await owner.screenshot({ path: `${SHOTS}/cis-statement.png`, fullPage: true });
  await owner.click('#statement-dialog button[value="close"]');

  step('Fill the employer reference in and the statement is complete');
  await owner.fill('#employer-ref', '123/AB45678');
  await owner.click('#save-settings');
  await owner.waitForTimeout(1500);
  await owner.click('[data-statement="per_seed_dave"]');
  await owner.waitForSelector('#statement-dialog[open]');
  await owner.waitForTimeout(600);
  check(!/Incomplete/i.test(await owner.textContent('#statement-body')),
    'nothing missing now', 'still reported as incomplete after the reference was set');
  await owner.click('#statement-dialog button[value="close"]');

  /* ----------------------------------------- the office cannot set rates */

  step('An office login can record a payment but cannot change what is deducted');
  const made = await owner.evaluate(async () => {
    const res = await fetch(`${window.BUILDEROS_CONFIG.apiBase}/api/users`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${localStorage.getItem('builderos.ownerToken')}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'Office CIS', role: 'office' }),
    });
    return res.json();
  });

  const office = await ctx.browser().newContext({ viewport: { width: 420, height: 1400 } });
  const op = await office.newPage();
  await signedIn(op, made.token);
  await op.goto(`${WEB}/cis.html`);
  await op.waitForSelector('#return-rows', { timeout: 20000 });
  await op.waitForTimeout(1000);
  check(await op.locator('#save-settings').isHidden(),
    'the employer reference is not theirs to set',
    'an office login was offered the employer reference');
  check(await op.locator('[data-status]').count() === 0,
    'nor is anyone\'s deduction rate',
    'an office login was offered the CIS status buttons');

  const boundary = await op.evaluate(async () => {
    const call = (path, init) => fetch(`${window.BUILDEROS_CONFIG.apiBase}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${localStorage.getItem('builderos.ownerToken')}`,
        'Content-Type': 'application/json',
      },
    }).then((r) => r.status);
    return {
      recordPayment: await call('/api/cis/payments', {
        method: 'POST',
        body: JSON.stringify({ person_id: 'per_seed_dave', paid_on: '2026-11-20', gross: 100 }),
      }),
      changeRate: await call('/api/cis/people/per_seed_dave', {
        method: 'PATCH', body: JSON.stringify({ cis_status: 'gross' }),
      }),
      changeReference: await call('/api/settings', {
        method: 'PATCH', body: JSON.stringify({ employer_reference: 'hacked' }),
      }),
    };
  });
  check(boundary.recordPayment === 201, 'the Worker lets them record a payment',
    `recording gave ${boundary.recordPayment}`);
  check(boundary.changeRate === 403, 'and refuses them the deduction rate',
    `changing a rate gave ${boundary.changeRate}, not 403`);
  check(boundary.changeReference === 403, 'and the employer reference the return is filed under',
    `changing the reference gave ${boundary.changeReference}, not 403`);
  await office.close();

  step('Console');
  reportConsole(errors, before);

  await browser.close();
  return failureCount();
}
