/**
 * Who can do what.
 *
 * This guards every owner-side route, so the tests are mostly about the
 * boundaries: that a token is never stored in a form that could be replayed,
 * that a revoked login stops working, and that the one role separation that
 * matters — who can change the rates every quote is costed from — holds.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { authenticate, can, required, hashToken, safeEqual, CAPABILITIES, ROLES } from '../src/auth.js';

const req = (token) => new Request('https://x.test/api/quotes', {
  headers: token ? { Authorization: `Bearer ${token}` } : {},
});

/**
 * A stand-in for D1.
 *
 * It reads the SQL, because authenticate() now asks two different questions —
 * is this a session, and is this an access key — and a fake that answered both
 * the same way would let a users row pass as a session and prove nothing.
 *
 * @param {object|null} user     a row in `users`, matched on token_hash
 * @param {object|null} session  a row in `sessions` joined to its user
 * @param {string[]} missing     tables this deployment does not have
 */
const db = ({ user = null, session = null, missing = [] } = {}) => ({
  prepare: (sql) => {
    const table = /FROM sessions/i.test(sql) ? 'sessions'
      : /FROM user_passwords/i.test(sql) ? 'user_passwords' : 'users';
    return {
      bind: (hash) => ({
        first: async () => {
          if (missing.includes(table)) throw new Error(`D1_ERROR: no such table: ${table}`);
          if (table === 'sessions') return session && session.token_hash === hash ? session : null;
          return user && user.token_hash === hash ? user : null;
        },
        run: async () => ({ meta: { changes: 1 } }),
      }),
    };
  },
});

/** The old name, kept so the existing tests read the same. */
const dbWith = (row) => db({ user: row });

/* ----------------------------------------------------------- the token */

test('a token is only ever stored as a hash', async () => {
  const token = 'super-secret-token';
  const hash = await hashToken(token);
  assert.match(hash, /^[0-9a-f]{64}$/, 'SHA-256, hex');
  assert.ok(!hash.includes(token));
  assert.equal(hash, await hashToken(token), 'and the same token always hashes the same');
  assert.notEqual(hash, await hashToken(`${token} `), 'while a different one does not');
});

test('the built-in owner token still works, so nobody is locked out', async () => {
  const res = await authenticate(req('env-owner'), { OWNER_TOKEN: 'env-owner' }, null);
  assert.equal(res.ok, true);
  assert.equal(res.actor.role, 'owner');
  assert.equal(res.actor.built_in, true);
});

test('a wrong or missing token is refused', async () => {
  for (const t of [undefined, '', 'nope']) {
    const res = await authenticate(req(t), { OWNER_TOKEN: 'env-owner' }, null);
    assert.equal(res.ok, false, `token ${JSON.stringify(t)} should be refused`);
    assert.equal(res.error, 'Unauthorized.');
  }
});

test('a real account signs in by the hash of its token', async () => {
  const token = 'office-persons-token';
  const db = dbWith({ id: 'usr_1', name: 'Ellie', role: 'office', active: 1, token_hash: await hashToken(token) });
  const res = await authenticate(req(token), { OWNER_TOKEN: 'env-owner' }, db);
  assert.equal(res.ok, true);
  assert.equal(res.actor.name, 'Ellie');
  assert.equal(res.actor.role, 'office');
  assert.ok(!res.actor.built_in);
});

test('a revoked login stops working, and is told why', async () => {
  const token = 'was-valid';
  const db = dbWith({ id: 'usr_1', name: 'Ellie', role: 'office', active: 0, token_hash: await hashToken(token) });
  const res = await authenticate(req(token), { OWNER_TOKEN: 'env-owner' }, db);
  assert.equal(res.ok, false);
  // Distinguished from a typo on purpose: the person has used this before.
  assert.match(res.error, /turned off/);
});

test('one person being revoked does not affect anyone else', async () => {
  const live = 'still-good';
  const db = dbWith({ id: 'usr_2', name: 'Kaz', role: 'office', active: 1, token_hash: await hashToken(live) });
  assert.equal((await authenticate(req(live), {}, db)).ok, true);
  assert.equal((await authenticate(req('someone-elses-revoked-token'), {}, db)).ok, false);
});

test('comparison is constant time', () => {
  assert.equal(safeEqual('abc', 'abc'), true);
  assert.equal(safeEqual('abc', 'abd'), false);
  assert.equal(safeEqual('abc', 'abcd'), false);
  assert.equal(safeEqual('', ''), true);
});

/* ------------------------------------------------------- capabilities */

test('the owner can do everything', () => {
  for (const cap of ['read', 'write', 'money', 'admin']) {
    assert.equal(can({ role: 'owner' }, cap), true, cap);
  }
});

test('an office login does the paperwork but cannot move the rates', () => {
  const office = { role: 'office' };
  assert.equal(can(office, 'read'), true);
  assert.equal(can(office, 'write'), true, 'quotes, jobs, invoices');
  // The separation that matters: writing a quote at the rates you were given is
  // a different act from changing what the rates are.
  assert.equal(can(office, 'money'), false, 'the price book is the owner\'s');
  assert.equal(can(office, 'admin'), false, 'and so are the logins');
});

test('a viewer can only look', () => {
  const viewer = { role: 'viewer' };
  assert.equal(can(viewer, 'read'), true);
  for (const cap of ['write', 'money', 'admin']) assert.equal(can(viewer, cap), false, cap);
});

test('nobody with no actor can do anything', () => {
  for (const cap of ['read', 'write', 'money', 'admin']) {
    assert.equal(can(null, cap), false);
    assert.equal(can({ role: 'invented' }, cap), false, 'an unknown role grants nothing');
  }
});

/* --------------------------------------------------- route requirements */

test('reads need read, writes need write', () => {
  assert.equal(required('GET', 'quotes'), 'read');
  assert.equal(required('HEAD', 'jobs'), 'read');
  assert.equal(required('POST', 'quotes'), 'write');
  assert.equal(required('PATCH', 'jobs'), 'write');
  assert.equal(required('DELETE', 'invoices'), 'write');
});

test('the price book and templates need money, accounts need admin', () => {
  assert.equal(required('POST', 'pricebook'), 'money');
  assert.equal(required('POST', 'templates'), 'money');
  // Reading them is still just reading — an office login prices quotes from
  // the book and has to be able to see it.
  assert.equal(required('GET', 'pricebook'), 'read');
  assert.equal(required('GET', 'templates'), 'read');
  assert.equal(required('GET', 'users'), 'admin', 'even listing logins is owner-only');
  assert.equal(required('POST', 'users'), 'admin');
});

test('a route nobody thought about still needs a capability', () => {
  // The rule is derived from the method, so a resource added later is covered
  // rather than open.
  assert.equal(required('POST', 'something-new'), 'write');
  assert.equal(required('GET', 'something-new'), 'read');
});

test('every role in the table is a declared role, and vice versa', () => {
  assert.deepEqual(ROLES.sort(), Object.keys(CAPABILITIES).sort());
  assert.deepEqual(ROLES.sort(), ['office', 'owner', 'viewer']);
});

test('a Worker without the accounts migration says so instead of failing opaquely', async () => {
  // An owner who deployed before this existed has no `users` table. The 500
  // they would otherwise get names nothing they can act on.
  const broken = db({ missing: ['users', 'sessions', 'user_passwords'] });
  const res = await authenticate(req('somebody-elses-key'), { OWNER_TOKEN: 'owner-key' }, broken);
  assert.equal(res.ok, false);
  assert.match(res.error, /0007_users\.sql/);
  assert.match(res.error, /owner key/i);
});

test('and the owner can still get in to fix it', async () => {
  const broken = db({ missing: ['users', 'sessions', 'user_passwords'] });
  const res = await authenticate(req('owner-key'), { OWNER_TOKEN: 'owner-key' }, broken);
  assert.equal(res.ok, true);
  assert.equal(res.actor.role, 'owner');
});

test('any other database fault is not swallowed', async () => {
  // Reporting a real D1 outage as "run a migration" would send the owner off
  // to change their schema over a transient fault.
  const broken = {
    prepare: () => ({ bind: () => ({ first: async () => { throw new Error('D1_ERROR: network'); } }) }),
  };
  await assert.rejects(
    () => authenticate(req('somebody-elses-key'), { OWNER_TOKEN: 'owner-key' }, broken),
    /network/,
  );
});

test('CIS splits the clerical half from the half that changes what tax is paid', () => {
  // Recording a payment already made is office work.
  assert.equal(required('POST', 'cis', 'payments'), 'write');
  assert.equal(required('DELETE', 'cis', 'payments'), 'write');
  // Setting someone's deduction rate, or the reference the return is filed
  // under, decides what tax is paid in the owner's name.
  assert.equal(required('PATCH', 'cis', 'status'), 'money');
  assert.equal(required('POST', 'settings'), 'money');
  // Reading is reading.
  assert.equal(required('GET', 'cis'), 'read');
  assert.equal(required('GET', 'settings'), 'read');
});

/* ---------------------------------------------------------------- sessions */

import { expired } from '../src/auth.js';

const future = () => new Date(Date.now() + 86400000).toISOString().replace('T', ' ').slice(0, 19);
const past = () => new Date(Date.now() - 86400000).toISOString().replace('T', ' ').slice(0, 19);

test('a session signs you in, and says so', async () => {
  const token = 'a-session-token';
  const res = await authenticate(req(token), {}, db({
    session: {
      id: 'usr_1', name: 'Ellie', role: 'office', active: 1,
      session_id: 'ses_1', expires_at: future(), token_hash: await hashToken(token),
    },
  }));
  assert.equal(res.ok, true);
  assert.equal(res.actor.name, 'Ellie');
  assert.equal(res.actor.session_id, 'ses_1');
  assert.equal(res.actor.via, 'session', 'so a screen can tell a password login from a pasted key');
});

test('an expired session is refused, in words that say what to do', async () => {
  const token = 'an-old-session';
  const res = await authenticate(req(token), {}, db({
    session: {
      id: 'usr_1', name: 'Ellie', role: 'office', active: 1,
      session_id: 'ses_1', expires_at: past(), token_hash: await hashToken(token),
    },
  }));
  assert.equal(res.ok, false);
  assert.match(res.error, /signed out/i);
  assert.equal(res.expired, true);
});

test('a session belonging to a turned-off login is refused', async () => {
  const token = 'tok';
  const res = await authenticate(req(token), {}, db({
    session: {
      id: 'usr_1', name: 'Ellie', role: 'office', active: 0,
      session_id: 'ses_1', expires_at: future(), token_hash: await hashToken(token),
    },
  }));
  assert.equal(res.ok, false);
  assert.match(res.error, /turned off/i);
});

test('an access key still works alongside sessions', async () => {
  // Existing keys must not stop working the day passwords arrive.
  const key = 'an-access-key';
  const res = await authenticate(req(key), {}, db({
    user: { id: 'usr_2', name: 'Kaz', role: 'office', active: 1, token_hash: await hashToken(key) },
  }));
  assert.equal(res.ok, true);
  assert.equal(res.actor.via, 'key');
});

test('a deployment with no sessions table still lets keys through', async () => {
  const key = 'an-access-key';
  const res = await authenticate(req(key), {}, db({
    user: { id: 'usr_2', name: 'Kaz', role: 'office', active: 1, token_hash: await hashToken(key) },
    missing: ['sessions'],
  }));
  assert.equal(res.ok, true, 'the sessions lookup must not break a Worker that predates it');
});

test('expiry is read in UTC, whatever the format', () => {
  assert.equal(expired('2020-01-01 00:00:00'), true);
  assert.equal(expired('2099-01-01 00:00:00'), false);
  assert.equal(expired('2099-01-01T00:00:00Z'), false);
  assert.equal(expired(null), true, 'no expiry is not an eternal session');
  assert.equal(expired('not a date'), true);
  // The boundary is "at or before now", so a session cannot live one tick past.
  assert.equal(expired('2026-06-01T00:00:00Z', Date.parse('2026-06-01T00:00:00Z')), true);
});
