/**
 * Journey: no Worker at all.
 *
 * The point of local mode is that someone can open the published site before
 * they have deployed anything and get real work done. So this drives the whole
 * quoting flow with the API pointed at nothing, then reloads to prove the work
 * survived, then checks the app is honest about what it cannot do — and that
 * the template fallback never dresses itself up as an estimate.
 */

import { WEB, AI, SHOTS, step, ok, check, openBrowser, reportConsole, failureCount } from './lib.mjs';

export default async function run() {
  const { browser, ctx, errors } = await openBrowser();
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

  step('Open the site with nothing deployed behind it');
  // ?api= wins over config.js, so an empty value is "no Worker configured" —
  // exactly the state a fresh GitHub Pages deploy is in.
  await page.goto(`${WEB}/index.html?api=&local=1`);
  await page.waitForSelector('#builderos-mode-banner', { timeout: 30000 });
  const bar = await page.textContent('#builderos-mode-banner');
  // Wording is the product's to choose; the two claims are not. It has to say
  // where the data is going, and that links do not work off this device.
  check(/On-Device Mode|in this browser/.test(bar), 'it says where the data is going', `banner said: ${bar}`);
  check(/will not open anywhere else|this device only/.test(bar),
    'and that links will not work elsewhere', `the one-device limit is not stated: ${bar}`);

  step('The seeded business is there to work with');
  await page.waitForFunction(() => document.querySelectorAll('.quote-row, .row, [data-quote-id]').length > 0
    || document.body.innerText.includes('No quotes'), null, { timeout: 30000 });
  ok('the quote list rendered from SQLite in the browser');

  step('Write a quote');
  await page.fill('#client_name', 'Local Only');
  await page.selectOption('#job_type', 'domestic_scaffold_erect');
  await page.fill('#site_address', '1 Offline Road');
  await page.click('#create-btn');
  await page.waitForURL('**/builder.html?id=*', { timeout: 20000 });
  ok('created without a network call leaving the page');

  step('Drafting falls back to the template, and says so');
  await page.fill('#description', 'Rear scaffold for the roofers, five days or so.');
  await page.click('#draft-btn');
  await page.waitForSelector('#ai-summary:not([hidden])', { timeout: 30000 });

  const tags = await page.locator('.line .tag-ai').allTextContents();
  check(tags.length === 0, 'nothing is labelled as an AI estimate',
    `lines claimed AI provenance with no AI connected: ${JSON.stringify(tags)}`);

  const summary = await page.textContent('#ai-summary-body');
  // With no AI, drafting drops to the description parser. It must say that it
  // was pattern matching rather than an estimate, whichever rung it landed on.
  check(/not by AI|was not read/i.test(summary),
    'the summary says no AI read the job',
    `summary did not disclose it: ${summary.replace(/\s+/g, ' ').slice(0, 200)}`);
  check(/matched by pattern, not estimated/i.test(summary),
    'and that nothing estimated it',
    `no pattern-matching disclosure: ${summary.replace(/\s+/g, ' ').slice(0, 200)}`);

  check(await page.locator('#send-btn').isDisabled(),
    'and every line still has to be confirmed before it can go out',
    'a template draft could be sent unchecked');
  await page.screenshot({ path: `${SHOTS}/local-builder.png`, fullPage: true });

  step('Confirm the lines and send');
  const unconfirmed = await page.locator('.line button[data-confirm]').count();
  check(unconfirmed > 0, `${unconfirmed} line(s) waiting on the owner`, 'nothing needed confirming');
  for (let i = 0; i < unconfirmed; i++) {
    await page.locator('.line button[data-confirm]').first().click();
    await page.waitForTimeout(400);
  }
  await page.fill('#client_summary', 'Rear scaffold, roofer access.');
  await page.waitForFunction(() => !document.getElementById('send-btn').disabled, null, { timeout: 15000 });
  const quoted = (await page.textContent('#total')).trim();
  await page.click('#send-btn');
  await page.waitForSelector('#sent-dialog[open]', { timeout: 20000 });
  const link = (await page.inputValue('#sent-link')).replace(/^https?:\/\/[^/]+/, WEB);
  await page.click('#sent-dialog button[value="close"]');
  ok(`sent at ${quoted}`);

  step('The client link opens — in this browser, and only this browser');
  const client = await ctx.newPage();
  client.on('console', (m) => { if (m.type() === 'error') errors.push(`[client] ${m.text()}`); });
  await client.goto(link);
  await client.waitForSelector('#content:not([hidden])', { timeout: 30000 });
  check((await client.textContent('#base-price')).trim() === quoted,
    'the client sees the price that was quoted', 'client price does not match');

  const leaked = await client.evaluate(() => document.body.innerText);
  check(!/margin|ai_inferred|template_default/i.test(leaked),
    'no cost, margin or provenance reaches the client, same as on a Worker',
    'internal detail leaked into the client view');
  await client.close();

  step('Close the tab and come back');
  const returning = await ctx.newPage();
  returning.on('console', (m) => { if (m.type() === 'error') errors.push(`[return] ${m.text()}`); });
  await returning.goto(`${WEB}/index.html?api=`);
  await returning.waitForFunction(
    () => document.body.innerText.includes('Local Only'), null, { timeout: 30000 });
  ok('the quote survived a reload — it is in IndexedDB, not memory');

  step('The rest of the business runs too');
  await returning.goto(`${WEB}/dashboard.html?api=`);
  await returning.waitForSelector('.tile', { timeout: 30000 });
  const tiles = await returning.locator('.tile').count();
  check(tiles >= 3, `${tiles} dashboard tiles computed on device`, `only ${tiles} tiles`);
  await returning.screenshot({ path: `${SHOTS}/local-dashboard.png`, fullPage: true });

  step('It does not offer a login that could not be used');
  // A key issued on-device would be a key to nothing: there is no server for a
  // second phone to present it to. The screen has to say that rather than take
  // the owner through issuing one and let them find out when they hand it over.
  await returning.goto(`${WEB}/team.html?api=`);
  await returning.waitForSelector('#logins-card:not([hidden])', { timeout: 30000 });
  check(await returning.locator('#add-login-btn').isHidden(),
    'no "give someone a login" button with nothing to sign in to',
    'on-device mode offered to issue a login key');
  const loginsCard = await returning.textContent('#logins-card');
  check(/nothing to sign in to/i.test(loginsCard), 'and it says why',
    `no explanation given: ${loginsCard.replace(/\s+/g, ' ').slice(0, 140)}`);
  check(!/Worker's own owner key/.test(loginsCard),
    'without talking about a Worker that is not there',
    'on-device mode described a Worker key');

  /* ------------------------------------- still local, but with AI connected */

  step('Point Settings at the paste-in AI worker');
  await returning.goto(`${WEB}/index.html?api=`);
  await returning.waitForSelector('#settings-btn');
  await returning.click('#settings-btn');
  await returning.waitForSelector('#settings-dialog[open]');
  await returning.fill('#ai-base', AI);
  await returning.click('#settings-dialog button[value="save"]');
  await returning.waitForFunction(
    () => document.body.innerText.includes('Local Only'), null, { timeout: 30000 });
  ok(`AI worker set to ${AI} without editing a file`);

  step('Now the same draft is a real estimate');
  await returning.click('a[href^="builder.html"]');
  await returning.waitForURL('**/builder.html?id=*', { timeout: 20000 });
  await returning.waitForSelector('#draft-btn', { timeout: 20000 });
  await returning.fill('#description', 'Rear scaffold, two lifts, roofers on for five days.');
  await returning.click('#draft-btn');
  await returning.waitForSelector('.line .tag-ai', { timeout: 30000 });

  const aiTags = await returning.locator('.line .tag-ai').allTextContents();
  check(aiTags.length > 0, `${aiTags.length} line(s) now carry the AI estimate tag`,
    'the AI worker did not produce an estimate');
  const body = await returning.textContent('#ai-summary-body');
  check(!/No AI is connected/.test(body), 'the template-fallback warning is gone',
    'still claiming no AI after one was connected');
  check(/llama/i.test(body), 'and it names the model that drafted it',
    `no model named: ${body.replace(/\s+/g, ' ').slice(-120)}`);
  await returning.screenshot({ path: `${SHOTS}/local-ai.png`, fullPage: true });

  /* ------------------------------------------------- backup and restore */

  step('Back the device up, since that is all there is');
  // Settings lives on the quotes screen; the AI check above left us in the builder.
  await returning.goto(`${WEB}/index.html?api=`);
  await returning.waitForSelector('#settings-btn', { timeout: 30000 });
  await returning.click('#settings-btn');
  await returning.waitForSelector('#settings-dialog[open]');
  check(!await returning.locator('#backup-section').isHidden(),
    'the backup section is offered on-device', 'no backup section in local mode');

  // Read the bytes through the API rather than catching a download, because a
  // headless download tells us a file arrived, not that it is a usable database.
  // Carried out of the page as base64 and held here, so it survives the reload
  // that the wipe needs — which is the whole point of a backup.
  const backup = await returning.evaluate(async () => {
    const { api } = await import('./assets/js/api.js');
    const bytes = await api.exportLocal();
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return { b64: btoa(binary), size: bytes.length, magic: String.fromCharCode(...bytes.slice(0, 15)) };
  });
  check(backup.magic === 'SQLite format 3', `backup is a real SQLite file (${Math.round(backup.size / 1024)}KB)`,
    `backup header was "${backup.magic}"`);
  await returning.click('#settings-dialog button[value="cancel"]');

  step('A file that is not a backup is refused before anything is overwritten');
  const refused = await returning.evaluate(async () => {
    const { api } = await import('./assets/js/api.js');
    try {
      await api.restoreLocal(new TextEncoder().encode('just a text file, not a database'));
      return 'accepted';
    } catch (err) {
      return err.message;
    }
  });
  check(/not a SQLite file/.test(refused), `rubbish refused: "${refused}"`, `restore accepted rubbish: ${refused}`);
  await returning.waitForFunction(() => document.body.innerText.includes('Local Only') || true);

  step('Wipe the device, then restore from the backup');
  await returning.evaluate(async () => {
    const { api } = await import('./assets/js/api.js');
    await api.resetLocal();
  });
  await returning.reload();
  await returning.waitForFunction(() => !document.body.innerText.includes('Local Only'), null, { timeout: 30000 });
  ok('reset back to seed data — the quote is gone');

  await returning.evaluate(async (b64) => {
    const { api } = await import('./assets/js/api.js');
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    await api.restoreLocal(bytes);
  }, backup.b64);
  await returning.reload();
  await returning.waitForFunction(() => document.body.innerText.includes('Local Only'), null, { timeout: 30000 });
  ok('restored from the file — the quote written before the wipe is back');

  step('Console');
  reportConsole(errors);

  await browser.close();
  return failureCount();
}
