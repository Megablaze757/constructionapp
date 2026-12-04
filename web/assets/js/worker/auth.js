/* ------------------------------------------------------------------------- *
 * GENERATED FILE — DO NOT EDIT.
 * Built by worker/scripts/build-generated.mjs from worker/src/auth.js.
 * Edit the source and run: npm run build:generated
 * ------------------------------------------------------------------------- */

/**
 * Who is asking, and what they are allowed to do.
 *
 * Until now there was one shared OWNER_TOKEN. That is right for one owner and
 * wrong the moment a second person needs the dashboard: you cannot revoke one
 * person's access without changing everybody's, and every action in the log is
 * attributed to "the owner" whoever actually did it.
 *
 * Three things shape this module.
 *
 * **Tokens are stored hashed.** The database holds a SHA-256 of each token and
 * never the token itself, so a copy of the database — which in on-device mode
 * is a file the owner can email themselves — is not a set of working
 * credentials. A token is shown once, when it is minted, and cannot be read
 * back afterwards.
 *
 * **The built-in owner stays.** `OWNER_TOKEN` remains a valid credential with
 * the owner role. Without it a misconfigured users table would lock everyone
 * out of their own business, and there is no support desk to ring.
 *
 * **Permissions are capabilities, not role checks scattered through routes.**
 * One table below says what each role can do, so the answer to "can the office
 * manager change the price book" is in one place and can be read in full.
 */

// The one constant-time compare in the codebase, rather than a second copy of
// the same eight lines. Imported for use below and re-exported, because this
// module is where a reader looks for it.
import { safeEqual } from './http.js';

export { safeEqual };

/**
 * What each role may do.
 *
 *   read   see anything
 *   write  day-to-day paperwork: quotes, jobs, tasks, invoices, site logs
 *   money  the price book and the templates — the rates every quote is costed
 *          from. Separate from `write` because changing a rate silently
 *          re-prices future work, which is a different kind of act from
 *          writing a quote at the rates you were given.
 *   admin  accounts
 */
export const CAPABILITIES = {
  owner: ['read', 'write', 'money', 'admin'],
  office: ['read', 'write'],
  viewer: ['read'],
};

export const ROLES = Object.keys(CAPABILITIES);

export const can = (actor, capability) =>
  !!actor && (CAPABILITIES[actor.role] || []).includes(capability);

/** SHA-256, hex. The only form a token is ever stored in. */
export async function hashToken(token) {
  const bytes = new TextEncoder().encode(String(token));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function bearer(request) {
  const header = request.headers.get('Authorization') || '';
  return header.startsWith('Bearer ') ? header.slice(7).trim() : '';
}

/**
 * Identify the caller.
 *
 * @returns {Promise<{ok: true, actor: {id, name, role, built_in?: boolean}}
 *                 | {ok: false, error: string}>}
 */
export async function authenticate(request, env, db) {
  const token = bearer(request);
  if (!token) return { ok: false, error: 'Unauthorized.' };

  // The built-in owner. Compared in constant time because this one is a
  // configured secret rather than a hash lookup.
  if (env.OWNER_TOKEN && safeEqual(token, env.OWNER_TOKEN)) {
    return { ok: true, actor: { id: 'owner', name: 'Owner', role: 'owner', built_in: true } };
  }

  if (!db) return { ok: false, error: 'Unauthorized.' };

  const presented = await hashToken(token);

  // A session, from signing in with a username and password. Checked first
  // because it is now the ordinary way in; an access key is the exception.
  let row;
  try {
    const session = await db.prepare(
      `SELECT u.id, u.name, u.role, u.active, s.id AS session_id, s.expires_at
         FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ?1`,
    ).bind(presented).first();

    if (session) {
      if (!session.active) {
        return { ok: false, error: 'That login has been turned off. Ask the owner to re-enable it.' };
      }
      // Expiry is enforced on read rather than by deleting rows on a timer,
      // so a session cannot outlive its date because a cleanup job did not run.
      if (expired(session.expires_at)) {
        return { ok: false, error: 'You have been signed out. Sign in again.', expired: true };
      }
      return {
        ok: true,
        actor: {
          id: session.id, name: session.name, role: session.role,
          session_id: session.session_id, via: 'session',
        },
      };
    }
  } catch (err) {
    // A deployment without the sessions table still has to let access keys and
    // the built-in owner through, so this falls past rather than failing.
    if (!/no such table: sessions/i.test(err.message || '')) throw err;
  }

  try {
    row = await db
      .prepare('SELECT id, name, role, active FROM users WHERE token_hash = ?1')
      .bind(presented)
      .first();
  } catch (err) {
    // An already-deployed Worker that has not had the accounts migration
    // applied has no `users` table. Without this it answers every non-owner
    // key with a 500, which tells the owner nothing and tells them to look in
    // the wrong place. The built-in owner key is checked above and still works,
    // so this is recoverable from the dashboard rather than a lock-out.
    if (/no such table: users/i.test(err.message || '')) {
      return {
        ok: false,
        error: 'Logins are not set up on this Worker yet. Apply migrations/0007_users.sql '
          + 'to its database, then sign in with the owner key to issue logins.',
      };
    }
    throw err;
  }

  if (!row) return { ok: false, error: 'Unauthorized.' };
  // A deactivated account is told so rather than given a generic refusal: the
  // person is real, has used this before, and otherwise has no way to tell a
  // revoked login from a typo.
  if (!row.active) return { ok: false, error: 'That login has been turned off. Ask the owner to re-enable it.' };

  return { ok: true, actor: { id: row.id, name: row.name, role: row.role, via: 'key' } };
}

/** True when an ISO-ish timestamp is in the past. */
export function expired(at, now = Date.now()) {
  if (!at) return true;
  const t = Date.parse(`${String(at).replace(' ', 'T')}${/[Zz+]/.test(at) ? '' : 'Z'}`);
  return Number.isNaN(t) || t <= now;
}

/**
 * Which capability a request needs.
 *
 * Derived from the method and the resource rather than listed per route, so a
 * route added later is covered by default: anything that writes needs `write`,
 * and the two resources that move money or hand out access need more.
 */
export function required(method, resource, action) {
  if (resource === 'users') return 'admin';
  if (method === 'GET' || method === 'HEAD') return 'read';
  if (resource === 'pricebook' || resource === 'templates' || resource === 'settings') return 'money';
  // CIS. Recording a payment that has already been made is the clerical half,
  // and the half you would hand to an office manager. Deciding that somebody
  // is deducted at 20% rather than 30%, or setting the employer reference the
  // return is filed under, is not clerical — a wrong answer there is a wrong
  // tax return in your name.
  if (resource === 'cis') return action === 'payments' ? 'write' : 'money';
  return 'write';
}
