/**
 * Two people, two logins, one business.
 *
 * The point of this journey is the boundary. Everything else in the suite is
 * driven by the owner, who can do anything; this one hands a second person a
 * key and checks that the app in front of them is genuinely smaller — not
 * merely that some buttons are hidden, but that the Worker refuses the calls
 * behind them, and that turning the key off takes effect at once.
 *
 * It also covers the thing a shared token could never do: the owner revoking
 * one person's access without disturbing their own.
 */

import { WEB, API, TOKEN, SHOTS, step, ok, check, openBrowser, ownerPage, signedIn, reportConsole, failureCount } from './lib.mjs';

/** Straight to the API, as the owner, for the setup this journey needs. */
async function asOwner(pathname, method = 'GET', body) {
  const res = await fetch(`${API}${pathname}`, {
    method,
    headers: { Authorization: `Bearer ${TOKEN}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

export default async function run() {
  const { browser, ctx, errors } = await openBrowser();
  const before = errors.length;

  /* ----------------------------------------- the owner hands out a login */

  step('The owner gives the office manager a login');
  const owner = await ownerPage(ctx, errors);
  await owner.goto(`${WEB}/team.html`);
  await owner.waitForSelector('#logins-card:not([hidden])', { timeout: 20000 });
  ok('the logins card is offered to the owner');

  await owner.click('#add-login-btn');
  await owner.waitForSelector('#login-dialog[open]');
  await owner.fill('#l-name', 'Ellie Dawes');
  await owner.selectOption('#l-role', 'office');
  const blurb = await owner.textContent('#l-role-blurb');
  check(/cannot change/i.test(blurb), 'the role says in plain words what it cannot do',
    `the role blurb did not say what office excludes: ${blurb}`);
  await owner.fill('#l-username', 'ellie');
  await owner.fill('#l-password', 'rafters gull cement monday');
  await owner.click('#login-dialog button[value="save"]');

  await owner.waitForSelector('#handover-dialog[open]', { timeout: 30000 });
  await owner.screenshot({ path: `${SHOTS}/accounts-handover.png`, fullPage: true });
  await owner.click('#handover-dialog button[value="close"]');

  await owner.waitForSelector('.login-row', { timeout: 20000 });
  const listed = await owner.textContent('#logins');
  check(/Ellie Dawes/.test(listed) && /office/.test(listed),
    'she is listed with her role', `not listed: ${listed.replace(/\s+/g, ' ').slice(0, 120)}`);
  check(/has not signed in yet/.test(listed), 'and as not having signed in yet',
    'the list did not say she has never signed in');

  step('An access key, for software rather than for a person');
  // Keys are no longer how a person signs in, but an integration still needs
  // one, and every login created before passwords existed has one.
  await owner.click('.login-row [data-login]');
  await owner.waitForSelector('#login-dialog[open]');
  await owner.click('#l-reissue');
  await owner.waitForSelector('#key-dialog[open]', { timeout: 20000 });
  const key = (await owner.textContent('#key-value')).trim();
  check(key.length >= 20, `a key was issued (${key.length} characters)`,
    `no usable key was shown: "${key}"`);
  const keyNote = await owner.textContent('#key-dialog');
  check(/only time it is shown/i.test(keyNote), 'and the owner is told it cannot be read back',
    'nothing said the key is unrecoverable');
  await owner.screenshot({ path: `${SHOTS}/accounts-key.png`, fullPage: true });
  await owner.click('#key-dialog button[value="close"]');
  await owner.waitForTimeout(1000);

  /* --------------------------------------- a password, not a pasted key */

  step('The same, but with a password she can actually remember');
  await owner.click('#add-login-btn');
  await owner.waitForSelector('#login-dialog[open]');
  await owner.fill('#l-name', 'Kaz Nowak');
  await owner.selectOption('#l-role', 'office');
  await owner.fill('#l-username', 'kaz');

  await owner.fill('#l-password', 'scaffold123');
  await owner.waitForTimeout(350);
  check(/first passwords anybody tries/i.test(await owner.textContent('#l-strength')),
    'the words this trade reaches for first are refused as they are typed',
    'a trade word with digits on the end was accepted');

  await owner.fill('#l-password', 'kaz nowak builder');
  await owner.waitForTimeout(350);
  check(/contains your name/i.test(await owner.textContent('#l-strength')),
    'and so is their own name', 'a password containing their own name was accepted');

  await owner.fill('#l-password', 'rafters gull cement monday');
  await owner.waitForTimeout(350);
  check(/will do/i.test(await owner.textContent('#l-strength')),
    'while four ordinary words are fine — length is the rule, not symbols',
    'a good passphrase was refused');

  await owner.click('#login-dialog button[value="save"]');
  await owner.waitForSelector('#handover-dialog[open]', { timeout: 30000 });
  const handover = await owner.textContent('#handover');
  check(/kaz/.test(handover) && /rafters gull cement monday/.test(handover),
    'the owner is told what to pass on, which they typed anyway',
    `nothing useful to hand over: ${handover}`);
  await owner.click('#handover-dialog button[value="close"]');
  await owner.waitForTimeout(1200);
  check(/has not chosen their own password yet/.test(await owner.textContent('#logins')),
    'and the list says the password is still one the owner knows',
    'a password the owner set was not flagged as temporary');

  step('She signs in with it, and is made to choose her own');
  const kazCtx = await browser.newContext({ viewport: { width: 420, height: 1200 }, deviceScaleFactor: 1 });
  kazCtx.on('weberror', (e) => errors.push(String(e.error())));
  const kaz = await kazCtx.newPage();
  kaz.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await kaz.goto(`${WEB}/login.html`);
  await kaz.waitForSelector('#signin-card:not([hidden])', { timeout: 20000 });
  await kaz.fill('#username', 'kaz');
  await kaz.fill('#password', 'rafters gull cement monday');
  await kaz.click('#signin-btn');
  // The derivation is 600,000 iterations on purpose, so this is not instant.
  await kaz.waitForSelector('#change-card:not([hidden])', { timeout: 60000 });
  ok('signed in, and asked to choose her own before going further');

  await kaz.fill('#new-password', 'her own chosen passphrase');
  await kaz.fill('#new-password-2', 'her own chosen passphrase');
  await kaz.waitForTimeout(350);
  await kaz.click('#change-btn');
  await kaz.waitForURL('**/dashboard.html', { timeout: 90000 });
  ok('changed it and carried on');

  step('The password never left her device, and the server cannot reconstruct it');
  const stored = await owner.evaluate(async () => {
    const res = await fetch(`${window.BUILDEROS_CONFIG.apiBase}/api/users`, {
      headers: { Authorization: `Bearer ${localStorage.getItem('builderos.ownerToken')}` },
    });
    return JSON.stringify(await res.json());
  });
  check(!/her own chosen passphrase/.test(stored) && !/rafters gull cement/.test(stored),
    'no password appears anywhere the owner can read',
    'a password was readable through the API');

  step('Guessing at it stops working before it can succeed');
  // Derived once and replayed, because 600,000 iterations eight times over is
  // the client's cost to pay, not this test's.
  const guessing = await kaz.evaluate(async () => {
    const base = window.BUILDEROS_CONFIG.apiBase;
    const post = (p, body) => fetch(`${base}${p}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));

    const { salt } = await (await post('/session/challenge', { username: 'kaz' })).body;
    const mod = await import('./assets/js/worker/password.js');
    const wrong = await mod.deriveProof('definitely not it', salt);
    const seen = [];
    for (let i = 0; i < 9; i++) {
      const r = await post('/session', { username: 'kaz', proof: wrong });
      seen.push(r.status);
      if (r.status === 429) return { seen, message: r.body.error };
    }
    return { seen, message: null };
  });
  check(guessing.seen.includes(429), `it locks after ${guessing.seen.length} wrong guesses`,
    `no lockout after ${guessing.seen.length} attempts: ${guessing.seen.join(',')}`);
  check(/try again in/i.test(guessing.message || ''),
    'and says when they can try again rather than just refusing',
    `unhelpful lockout message: ${guessing.message}`);

  step('The login page does not say who works here');
  const enumeration = await kaz.evaluate(async () => {
    const base = window.BUILDEROS_CONFIG.apiBase;
    const ask = (username) => fetch(`${base}/session/challenge`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username }),
    }).then((r) => r.json());
    const real = await ask('kaz');
    const madeUp = await ask('definitely-nobody');
    const again = await ask('definitely-nobody');
    return {
      sameShape: real.salt.length === madeUp.salt.length && real.kdf === madeUp.kdf,
      stable: madeUp.salt === again.salt,
      different: real.salt !== madeUp.salt,
    };
  });
  check(enumeration.sameShape, 'an unknown username gets a salt of the same shape as a real one',
    'a made-up username was answered differently');
  check(enumeration.stable, 'and the same one every time, so trying twice reveals nothing',
    'the decoy changed between attempts, which gives it away');
  check(enumeration.different, 'while still not being anybody\'s real salt', 'the decoy collided with a real salt');
  await kazCtx.close();

  /* ------------------------------------------- she signs in on her phone */

  step('An access key still works, for software rather than people');
  // Her own browser context, not just her own tab: localStorage is shared
  // across tabs of one context, so a second tab here would already be carrying
  // the owner's key and would never see a sign-in screen at all.
  const herCtx = await browser.newContext({ viewport: { width: 420, height: 1100 }, deviceScaleFactor: 1 });
  herCtx.on('weberror', (e) => errors.push(String(e.error())));
  const hers = await herCtx.newPage();
  hers.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await hers.goto(`${WEB}/login.html`);
  await hers.waitForSelector('#signin-card:not([hidden])', { timeout: 20000 });
  // The key field is tucked behind "I was given a long access key instead",
  // because it is the exception now rather than the way in.
  await hers.click('#signin-card summary');
  await hers.fill('#key', key);
  await hers.click('#key-btn');
  await hers.waitForURL('**/dashboard.html', { timeout: 20000 });
  ok('signed in and landed on the dashboard');

  await hers.goto(`${WEB}/login.html`);
  await hers.waitForSelector('#signed-in-card:not([hidden])', { timeout: 20000 });
  const asWho = await hers.textContent('#signed-in-as');
  check(/Ellie Dawes/.test(asWho) && /office/.test(asWho), `it knows who she is: ${asWho.trim()}`,
    `wrong identity: ${asWho}`);

  step('A wrong key is refused, and not left behind');
  const wrongCtx = await browser.newContext({ viewport: { width: 420, height: 1100 }, deviceScaleFactor: 1 });
  const wrong = await wrongCtx.newPage();
  await wrong.goto(`${WEB}/login.html`);
  await wrong.waitForSelector('#signin-card:not([hidden])', { timeout: 20000 });
  await wrong.click('#signin-card summary');
  await wrong.fill('#key', 'definitely-not-a-real-key');
  await wrong.click('#key-btn');
  await wrong.waitForSelector('.notice-bad', { timeout: 20000 });
  const refusal = await wrong.textContent('.notice-bad');
  check(/not accepted/i.test(refusal), 'refused in words a person can act on',
    `unhelpful refusal: ${refusal}`);
  const leftover = await wrong.evaluate(() => localStorage.getItem('builderos.ownerToken'));
  check(!leftover, 'and the rejected key is not stored', `a dead key was left in storage: ${leftover}`);
  await wrongCtx.close();

  /* --------------------------------------------- what she cannot do, and why */

  step('Her app is smaller — and the Worker, not the UI, is what makes it so');
  await hers.goto(`${WEB}/team.html`);
  await hers.waitForSelector('#staff .line, #staff .card-body', { timeout: 20000 });
  check(await hers.locator('#logins-card').isHidden(),
    'she is not offered the logins card', 'an office login was shown the logins card');

  // The real boundary. Called from her own page so it carries her key.
  const refused = await hers.evaluate(async () => {
    const out = {};
    const call = async (path, init) => {
      const res = await fetch(path, {
        ...init,
        headers: {
          Authorization: `Bearer ${localStorage.getItem('builderos.ownerToken')}`,
          ...(init && init.body ? { 'Content-Type': 'application/json' } : {}),
        },
      });
      return { status: res.status, body: await res.json().catch(() => ({})) };
    };
    const base = new URL(window.BUILDEROS_CONFIG.apiBase);
    out.readQuotes = await call(`${base.origin}/api/quotes`);
    out.writeQuote = await call(`${base.origin}/api/quotes`, {
      method: 'POST',
      body: JSON.stringify({ client_name: 'Her Client', job_type: 'domestic_scaffold_erect', site_address: '9 Office St' }),
    });
    out.listLogins = await call(`${base.origin}/api/users`);
    out.changeRates = await call(`${base.origin}/api/templates`, {
      method: 'POST',
      body: JSON.stringify({ job_type: 'sneaky', name: 'x', line_items: [], default_margin: 1, margin_floor: 0 }),
    });
    return out;
  });

  check(refused.readQuotes.status === 200, 'she can read the quotes',
    `reading quotes gave ${refused.readQuotes.status}`);
  check(refused.writeQuote.status === 201, 'and write one — that is her job',
    `writing a quote gave ${refused.writeQuote.status}`);
  check(refused.listLogins.status === 403, 'but the Worker refuses her the logins list',
    `listing logins gave ${refused.listLogins.status}, not 403`);
  check(/owner's/i.test(refused.listLogins.body.error || ''),
    'and says whose job that is', `unclear 403: ${refused.listLogins.body.error}`);
  check(refused.changeRates.status === 403, 'and refuses her the rates every quote is costed from',
    `changing templates gave ${refused.changeRates.status}, not 403`);

  /* ------------------------------------------------ the owner turns it off */

  step('The owner turns her login off, and it stops working at once');
  await owner.goto(`${WEB}/team.html`);
  await owner.waitForSelector('.login-row', { timeout: 20000 });
  await owner.click('.login-row [data-login]');
  await owner.waitForSelector('#login-dialog[open]');
  await owner.click('#l-off');
  await owner.waitForSelector('.login-row[data-off]', { timeout: 20000 });
  ok('shown as turned off');

  const dead = await hers.evaluate(async () => {
    const res = await fetch(`${window.BUILDEROS_CONFIG.apiBase}/api/quotes`, {
      headers: { Authorization: `Bearer ${localStorage.getItem('builderos.ownerToken')}` },
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  });
  check(dead.status === 401, 'her key stopped working with no redeploy and no restart',
    `a revoked key still gave ${dead.status}`);
  check(/turned off/i.test(dead.body.error || ''),
    'and she is told it was turned off rather than given a blank refusal',
    `a revoked key gave an unhelpful error: ${dead.body.error}`);

  step("The owner's own access is untouched");
  const still = await asOwner('/api/quotes');
  check(still.status === 200, 'the owner can still work — one key off is not all keys off',
    `the owner was locked out too: ${still.status}`);

  step('Her next page load sends her to sign in, not to a broken screen');
  await hers.goto(`${WEB}/jobs.html`);
  await hers.waitForURL('**/login.html**', { timeout: 20000 });
  ok('bounced to the sign-in page');
  await hers.screenshot({ path: `${SHOTS}/accounts-revoked.png`, fullPage: true });

  /* ------------------------------------------------------- re-issuing a key */

  step('A lost key is replaced without creating a second person');
  await owner.goto(`${WEB}/team.html`);
  await owner.waitForSelector('.login-row', { timeout: 20000 });
  await owner.click('.login-row [data-login]');
  await owner.waitForSelector('#login-dialog[open]');
  await owner.click('#l-reissue');
  await owner.waitForSelector('#key-dialog[open]', { timeout: 20000 });
  const fresh = (await owner.textContent('#key-value')).trim();
  check(fresh !== key && fresh.length >= 20, 'a different key was issued',
    'the same key came back, which would not help anyone who lost it');
  await owner.click('#key-dialog button[value="close"]');

  const { status: oldStatus } = await (async () => {
    const res = await fetch(`${API}/api/quotes`, { headers: { Authorization: `Bearer ${key}` } });
    return { status: res.status };
  })();
  const { status: newStatus } = await (async () => {
    const res = await fetch(`${API}/api/quotes`, { headers: { Authorization: `Bearer ${fresh}` } });
    return { status: res.status };
  })();
  check(oldStatus === 401, 'the old key is dead', `the old key still gave ${oldStatus}`);
  check(newStatus === 200, 'the new one works, as the same person',
    `the new key gave ${newStatus}`);

  const { body: roster } = await asOwner('/api/users');
  const ellies = roster.users.filter((u) => u.name === 'Ellie Dawes');
  check(ellies.length === 1, 'and there is still only one of her',
    `re-issuing created ${ellies.length} accounts`);

  step('Console');
  reportConsole(errors, before);

  await browser.close();
  return failureCount();
}
