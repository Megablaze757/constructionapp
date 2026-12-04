/**
 * Passwords: what we ask for, and what we store.
 *
 * The derivation itself is standard PBKDF2 and not ours to test, so these are
 * about the decisions: that the stored value is never the password, that the
 * work factor matches current guidance, that an unknown username cannot be
 * told from a known one, and that the rules we impose are the ones that
 * actually resist guessing rather than the ones that annoy people.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  KDF, kdfLabel, parseKdf, deriveProof, hashProof, decoySalt, randomHex,
  passwordProblems, usernameProblems, normaliseUsername, lockoutState,
  MIN_LENGTH, MAX_ATTEMPTS,
} from '../src/password.js';

/* ------------------------------------------------------------ the hashing */

test('the work factor matches current OWASP guidance', () => {
  // 600,000 for PBKDF2-HMAC-SHA256. If this is ever lowered it should be a
  // decision somebody made on purpose, with this test in the diff.
  assert.equal(KDF.iterations, 600000);
  assert.equal(KDF.hash, 'SHA-256');
  assert.equal(KDF.bytes, 32);
});

test('the parameters survive a round trip, so an old password still verifies', () => {
  const label = kdfLabel(KDF);
  assert.equal(label, 'PBKDF2-SHA-256-600000-32');
  assert.deepEqual(parseKdf(label), { name: 'PBKDF2', hash: 'SHA-256', iterations: 600000, bytes: 32 });
  // An older, weaker set must still be readable — that is the whole point of
  // storing it, rather than assuming today's numbers.
  assert.deepEqual(parseKdf('PBKDF2-SHA-256-310000-32'),
    { name: 'PBKDF2', hash: 'SHA-256', iterations: 310000, bytes: 32 });
  assert.equal(parseKdf('nonsense'), null);
  assert.equal(parseKdf(''), null);
});

test('the same password and salt always derive the same proof', async (t) => {
  // Deliberately slow: this is 600,000 iterations, twice.
  t.diagnostic('running the real KDF');
  const a = await deriveProof('correct horse battery staple', 'abc123');
  const b = await deriveProof('correct horse battery staple', 'abc123');
  assert.equal(a, b);
  assert.match(a, /^[0-9a-f]{64}$/, '32 bytes, hex');
});

test('a different salt gives a different proof, so two people sharing a password do not share a hash', async () => {
  const a = await deriveProof('the same password', 'salt-one');
  const b = await deriveProof('the same password', 'salt-two');
  assert.notEqual(a, b);
});

test('what is stored is not the proof and not the password', async () => {
  const proof = await deriveProof('a password worth keeping', 'some-salt');
  const stored = await hashProof(proof);
  assert.match(stored, /^[0-9a-f]{64}$/);
  assert.notEqual(stored, proof, 'the proof is hashed again before storage');
  assert.ok(!stored.includes('a password'), 'and obviously is not the password');
  assert.equal(stored, await hashProof(proof), 'but is stable, or nobody could sign in twice');
});

/* -------------------------------------------------------- no enumeration */

test('an unknown username gets a salt that looks exactly like a real one', async () => {
  const a = await decoySalt('nobody', 'server-secret');
  assert.match(a, /^[0-9a-f]{32}$/, 'same shape as a real salt');
});

test('and the same one every time, or trying twice would reveal the trick', async () => {
  assert.equal(await decoySalt('nobody', 's'), await decoySalt('nobody', 's'));
  assert.equal(await decoySalt('NOBODY', 's'), await decoySalt('nobody', 's'), 'case-insensitively');
});

test('a different username gets a different decoy', async () => {
  assert.notEqual(await decoySalt('alice', 's'), await decoySalt('bob', 's'));
});

test('and a different server gets different decoys for the same name', async () => {
  assert.notEqual(await decoySalt('alice', 'secret-a'), await decoySalt('alice', 'secret-b'));
});

test('a real salt is random, not derived from anything', () => {
  const a = randomHex(16);
  const b = randomHex(16);
  assert.match(a, /^[0-9a-f]{32}$/);
  assert.notEqual(a, b);
});

/* ------------------------------------------------------------ what we ask */

test('length is the rule, not a zoo of character classes', () => {
  assert.deepEqual(passwordProblems('scaffold tower friday rain'), [],
    'four ordinary words are fine, and memorable');
  const short = passwordProblems('Ab1!xY');
  assert.equal(short.length, 1);
  assert.match(short[0], new RegExp(`${MIN_LENGTH} characters`));
  // The classic that passes most corporate rules and is still terrible.
  assert.ok(passwordProblems('Passw0rd!').length, 'Passw0rd! is not accepted');
});

test('the words this trade reaches for first are refused', () => {
  for (const p of ['scaffold123', 'builderos2026', 'password1234', 'letmein12345']) {
    assert.ok(passwordProblems(p).length, `${p} should be refused`);
  }
});

test('a password containing their own name is refused', () => {
  const probs = passwordProblems('ellie-dawes-scaffolding', { name: 'Ellie Dawes' });
  assert.ok(probs.some((p) => /your name/i.test(p)));
  const u = passwordProblems('edawes-is-the-best', { username: 'edawes' });
  assert.ok(u.some((p) => /your username/i.test(p)));
});

test('a stray space at either end is called out rather than silently trimmed', () => {
  // Trimming would mean the password they typed is not the password stored.
  assert.ok(passwordProblems(' a good long password').some((p) => /space/i.test(p)));
  assert.ok(passwordProblems('a good long password ').some((p) => /space/i.test(p)));
});

test('padding is not length', () => {
  assert.ok(passwordProblems('aaaaaaaaaaaaaa').length);
  assert.ok(passwordProblems('ababababababab').length);
  // ...but a long passphrase with few distinct letters is fine.
  assert.deepEqual(passwordProblems('abababababababababababab'), []);
});

test('a username is something you can say and type on a phone', () => {
  assert.deepEqual(usernameProblems('ellie'), []);
  assert.deepEqual(usernameProblems('ellie.dawes'), []);
  assert.deepEqual(usernameProblems('kaz_2'), []);
  assert.ok(usernameProblems('el').length, 'too short');
  assert.ok(usernameProblems('ellie dawes').length, 'no spaces');
  assert.ok(usernameProblems('.ellie').length, 'not starting with punctuation');
  assert.ok(usernameProblems('ellie@site.com').length);
  assert.ok(usernameProblems('x'.repeat(40)).length, 'too long');
});

test('usernames are one case, so Ellie and ellie are one person', () => {
  assert.equal(normaliseUsername('  Ellie  '), 'ellie');
  assert.equal(normaliseUsername('ELLIE'), 'ellie');
});

/* --------------------------------------------------------------- lockout */

test('a lock reports how long is left, rounded up so it is never "0 minutes"', () => {
  const soon = new Date(Date.now() + 30000).toISOString().replace('T', ' ').slice(0, 19);
  const state = lockoutState({ locked_until: soon });
  assert.equal(state.locked, true);
  assert.equal(state.minutes_remaining, 1);
});

test('a lock that has passed is not a lock', () => {
  const gone = new Date(Date.now() - 60000).toISOString().replace('T', ' ').slice(0, 19);
  assert.equal(lockoutState({ locked_until: gone }).locked, false);
  assert.equal(lockoutState({}).locked, false);
  assert.equal(lockoutState(null).locked, false);
});

test('there is a limit on guessing, and it is a small number', () => {
  assert.ok(MAX_ATTEMPTS <= 10, 'a login nobody can brute force in an afternoon');
  assert.ok(MAX_ATTEMPTS >= 5, 'but not so few that a bad morning locks somebody out');
});
