/* ------------------------------------------------------------------------- *
 * GENERATED FILE — DO NOT EDIT.
 * Built by worker/scripts/build-generated.mjs from worker/src/password.js.
 * Edit the source and run: npm run build:generated
 * ------------------------------------------------------------------------- */

/**
 * Passwords.
 *
 * A pasted 26-character key is not a login. Nobody can remember one, so it gets
 * sent over WhatsApp, written on the van wall, or shared between two people who
 * were each supposed to have their own. This module is the thing a person can
 * actually type.
 *
 * ## Why the slow part runs in the browser
 *
 * OWASP's figure for PBKDF2-HMAC-SHA256 is 600,000 iterations. On Cloudflare's
 * free plan a Worker gets **10ms of CPU per request**; 600,000 iterations is
 * hundreds of milliseconds, so doing it on the Worker would fail outright with
 * "Worker exceeded resource limits" — and quietly dropping the work factor to
 * fit would be a security decision made by a billing plan.
 *
 * So the browser does it. It derives
 *
 *     proof = PBKDF2-HMAC-SHA256(password, salt, 600000) → 32 bytes
 *
 * and sends the proof instead of the password. The Worker stores only
 * SHA-256(proof), which is one hash and comfortably inside 10ms.
 *
 * What that buys and what it does not:
 *
 *   - **The password never leaves the device.** Not in a request body, not in
 *     a log, not in the database.
 *   - **A stolen database is not a set of working credentials.** It holds
 *     SHA-256 of 32 effectively-random bytes; reversing that is infeasible, and
 *     recovering the password instead means paying the full 600,000-iteration
 *     cost per guess. That is exactly the cost PBKDF2 exists to impose, and it
 *     is still imposed — just at the other end of the wire.
 *   - **It is no stronger than TLS in transit.** The proof is replayable if
 *     someone can read the connection, precisely as a password would be. This
 *     is not a substitute for HTTPS and does not pretend to be.
 *
 * The parameters live here, beside the verification, and travel to the browser
 * in the generated copy of this file — so the two ends cannot drift apart and
 * leave everybody unable to sign in.
 */

/**
 * The derivation the browser performs.
 *
 * Stored per user as `password_kdf` so these can be raised later without
 * locking out everyone whose password was set under the old ones: a login is
 * verified with the parameters it was created with, then re-derived.
 */
export const KDF = {
  name: 'PBKDF2',
  hash: 'SHA-256',
  // OWASP Password Storage Cheat Sheet, checked 2026-12-04.
  iterations: 600000,
  bytes: 32,
};

/** How a stored parameter set is written down, so an old one is recognisable. */
export const kdfLabel = (k = KDF) => `${k.name}-${k.hash}-${k.iterations}-${k.bytes}`;

export function parseKdf(label) {
  const m = /^PBKDF2-(SHA-\d+)-(\d+)-(\d+)$/.exec(String(label || ''));
  if (!m) return null;
  return { name: 'PBKDF2', hash: m[1], iterations: Number(m[2]), bytes: Number(m[3]) };
}

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

/** Random bytes as hex. Used for salts and for session tokens. */
export function randomHex(bytes = 16) {
  return hex(crypto.getRandomValues(new Uint8Array(bytes)));
}

/**
 * Derive the proof from a password. Runs in the browser; slow on purpose.
 *
 * Exported from here rather than written twice so the client and the Worker
 * cannot disagree about what a proof is.
 */
export async function deriveProof(password, salt, kdf = KDF) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(String(password)), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: kdf.hash, salt: enc.encode(String(salt)), iterations: kdf.iterations },
    key,
    kdf.bytes * 8,
  );
  return hex(bits);
}

/** What the Worker stores: one fast hash of the proof, never the proof itself. */
export async function hashProof(proof) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(proof)));
  return hex(digest);
}

/**
 * A salt for a username that has no account.
 *
 * Sign-in asks for a salt before it can derive anything, so an honest "no such
 * user" here would turn the login page into a list of who works here. Instead
 * an unknown username gets a salt that is wrong but stable and well-formed:
 * derived from the username and a server secret, so it is the same on every
 * attempt and cannot be told apart from a real one. The attempt then fails at
 * verification, like a wrong password.
 */
export async function decoySalt(username, secret) {
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(String(secret || 'builderos')), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`salt:${String(username).toLowerCase()}`));
  return hex(sig).slice(0, 32);
}

/* ------------------------------------------------------------ what we ask */

/**
 * Whether a password is good enough to accept.
 *
 * Length first, because length is what actually resists guessing, and the
 * character-class rules people are used to mostly produce `Passw0rd!`. The
 * blocklist is short and specific to this trade: the words a builder reaches
 * for first are the words an attacker tries first.
 */
export const MIN_LENGTH = 10;

const COMMON = [
  'password', '123456', 'qwerty', 'letmein', 'welcome', 'admin', 'builder',
  'scaffold', 'builderos', 'changeme', 'password1', 'iloveyou', 'monkey',
  'abc123', 'football', 'liverpool', 'arsenal', 'chelsea',
];

export function passwordProblems(password, { name = '', username = '' } = {}) {
  const p = String(password || '');
  const problems = [];

  if (p.length < MIN_LENGTH) {
    problems.push(`Make it at least ${MIN_LENGTH} characters. Length is what stops it being guessed — `
      + 'three or four unrelated words is easier to remember than a short one with symbols in it.');
  }
  if (/^\s|\s$/.test(p)) problems.push('It starts or ends with a space, which is easy to mistype later.');

  const lower = p.toLowerCase();

  // A blocked word with decoration on it is still that word: "scaffold123"
  // and "Password!" are the first two guesses. But a long passphrase that
  // happens to contain one is fine — "scaffold tower friday rain" is a good
  // password, and refusing it would push people back to something short with a
  // symbol in it, which is the opposite of the point.
  const letters = lower.replace(/[^a-z]/g, '');
  if (COMMON.includes(letters)) {
    problems.push('That is one of the first passwords anybody tries, with a bit added on the end. '
      + 'Pick something that is not about this trade.');
  } else if (p.length < 16 && COMMON.some((c) => lower.includes(c))) {
    problems.push('It is built around one of the first words anybody tries. '
      + 'Either pick different words, or make it longer — a short password containing one is still weak.');
  }

  // Each part of a name separately: "Ellie Dawes" has to catch
  // "ellie-dawes-scaffolding", which the whole string with its space does not.
  for (const [what, value] of [['your name', name], ['your username', username]]) {
    const parts = String(value || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3);
    if (parts.some((w) => lower.includes(w))) {
      problems.push(`It contains ${what}, which is the first thing anybody who knows you would try.`);
      break;
    }
  }
  if (/^(.)\1+$/.test(p)) problems.push('It is the same character repeated.');
  if (new Set(p).size <= 3 && p.length < 20) problems.push('It only uses a couple of different characters.');

  return problems;
}

/** A username that can be typed on a phone, said aloud, and looked up. */
export function usernameProblems(username) {
  const u = String(username || '').trim();
  const problems = [];
  if (u.length < 3) problems.push('A username needs at least 3 characters.');
  if (u.length > 32) problems.push('Keep it under 32 characters.');
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(u)) {
    problems.push('Use letters and numbers, and . _ or - in the middle. No spaces — they are too easy to mistype on a phone.');
  }
  return problems;
}

/** Stored and compared in one case, so "Ellie" and "ellie" are one person. */
export const normaliseUsername = (u) => String(u || '').trim().toLowerCase();

/* -------------------------------------------------------------- lockout */

/**
 * How many wrong guesses before a login stops answering, and for how long.
 *
 * Short enough that somebody who has genuinely forgotten is not locked out of
 * their afternoon, long enough that guessing at it is pointless. The owner can
 * always reissue; this is about the attempt, not the account.
 */
export const MAX_ATTEMPTS = 8;
export const LOCKOUT_MINUTES = 15;

export function lockoutState(user, now = new Date()) {
  const until = user?.locked_until ? Date.parse(`${user.locked_until.replace(' ', 'T')}Z`) : 0;
  const ms = until - now.getTime();
  if (!(ms > 0)) return { locked: false, minutes_remaining: 0 };
  return { locked: true, minutes_remaining: Math.max(1, Math.ceil(ms / 60000)) };
}
