import './pwa.js';
import { api, requireSession, signOut, allowed, isLocal, price, formatDate, esc, ApiError } from './api.js';
// The same derivation the sign-in page uses, from the Worker's own source, so
// a password set here is one that can be signed in with.
import {
  KDF, kdfLabel, deriveProof, randomHex, passwordProblems, usernameProblems,
} from './worker/password.js';

const $ = (id) => document.getElementById(id);
let people = [];
let editingId = null;
let logins = [];
let editingLogin = null;

/**
 * What each role means, in the words the owner would use.
 *
 * The server holds the authoritative table (worker/src/auth.js); this is the
 * plain-English gloss on it, so the owner is choosing a job rather than a
 * permission set.
 */
const ROLE_BLURB = {
  owner: 'Everything you can do, including rates, templates and handing out logins. '
    + 'Only give this to someone you would trust with the bank.',
  office: 'Quotes, jobs, invoices, site logs — the day-to-day paperwork. Cannot change '
    + 'the rates those quotes are costed from, and cannot hand out logins.',
  viewer: 'Can look at everything and change nothing. For an accountant, or anyone who '
    + 'needs the numbers but should not be editing them.',
};

const banner = (kind, html) =>
  ($('banner').innerHTML = `<div class="card"><div class="card-body"><div class="notice notice-${kind}">${html}</div></div></div>`);

function reportError(err) {
  if (err instanceof ApiError && err.status === 401) signOut();
  banner('bad', err instanceof ApiError && err.status === 401
    ? '<strong>That login is no longer accepted.</strong> <a href="login.html">Sign in again</a>.'
    : `<strong>Error.</strong> ${esc(err.message)}`);
}

async function boot() {
  if (!await requireSession()) return;
  await load();
  // Logins are the owner's business. The server refuses them for anyone else
  // regardless; this just avoids showing a card that could only produce a 403.
  if (await allowed('admin')) await loadLogins();
}

async function load() {
  try {
    ({ people } = await api.people($('show-inactive').checked));
    render();
  } catch (err) {
    reportError(err);
  }
}

function render() {
  for (const [kind, host] of [['staff', $('staff')], ['subcontractor', $('subs')]]) {
    const rows = people.filter((p) => p.kind === kind);
    host.innerHTML = rows.length
      ? rows.map(personRow).join('')
      : '<div class="card-body muted">Nobody here yet.</div>';
  }
  document.querySelectorAll('[data-edit]').forEach((b) =>
    b.addEventListener('click', () => openDialog(b.dataset.edit)));
}

function personRow(p) {
  const detail = [p.role, p.trade].filter(Boolean).join(' · ');
  return `
    <div class="line ${p.active ? '' : 'unconfirmed'}">
      <div class="line-desc">
        <span>${esc(p.name)}</span>
        ${p.active ? '' : '<span class="tag">left</span>'}
        ${p.active_jobs > 0 ? `<span class="tag">${p.active_jobs} job${p.active_jobs > 1 ? 's' : ''}</span>` : ''}
      </div>
      <div class="line-price">${p.day_rate ? `${price(p.day_rate)}/day` : ''}</div>
      <div class="line-qty">${esc(detail || '—')}${p.phone ? ` · <a href="tel:${esc(p.phone)}">${esc(p.phone)}</a>` : ''}</div>
      <div class="line-actions">
        ${p.phone ? `<a class="btn btn-sm btn-whatsapp" href="https://wa.me/${esc(p.phone.replace(/[^0-9]/g, ''))}" target="_blank" rel="noopener" style="padding:4px 10px; font-size:12px; min-height:36px;">💬 WhatsApp</a>` : ''}
        <button class="btn btn-sm" type="button" data-edit="${esc(p.id)}">edit</button>
      </div>
    </div>`;
}

/* ---------------------------------------------------------------- dialog */

const dialog = $('person-dialog');

function openDialog(id) {
  editingId = id || null;
  const p = id ? people.find((x) => x.id === id) : null;
  $('person-title').textContent = p ? `Edit ${p.name}` : 'Add someone';
  $('p-name').value = p?.name || '';
  $('p-kind').value = p?.kind || 'staff';
  $('p-trade').value = p?.trade || '';
  $('p-role').value = p?.role || '';
  $('p-phone').value = p?.phone || '';
  $('p-rate').value = p?.day_rate ?? '';
  // Only offer "mark as left" for someone currently active.
  $('p-deactivate').hidden = !p || !p.active;
  // A crew link only makes sense for someone who is still working here.
  $('p-link').hidden = !p || !p.active;
  dialog.showModal();
}

$('add-btn').addEventListener('click', () => openDialog(null));
$('show-inactive').addEventListener('change', load);

dialog.addEventListener('close', async () => {
  const action = dialog.returnValue;
  if (action === 'cancel') return;

  try {
    if (action === 'link') {
      const { url, token } = await api.crewLink(editingId);
      // PUBLIC_APP_URL may not be set locally, so fall back to this origin.
      const full = url && url.startsWith('http')
        ? url
        : `${location.origin}${location.pathname.replace(/team\.html$/, '')}crew.html?t=${token}`;
      $('link-url').value = full;
      $('open-link').href = full;
      $('link-dialog').showModal();
      return;
    }
    if (action === 'deactivate') {
      await api.deactivatePerson(editingId);
      banner('ok', 'Marked as left. Their past jobs keep their name on them.');
      return load();
    }

    const name = $('p-name').value.trim();
    if (!name) return banner('bad', 'A name is required.');
    const payload = {
      name,
      kind: $('p-kind').value,
      trade: $('p-trade').value.trim() || null,
      role: $('p-role').value.trim() || null,
      phone: $('p-phone').value.trim() || null,
      day_rate: $('p-rate').value === '' ? null : Number($('p-rate').value),
    };
    if (editingId) await api.patchPerson(editingId, payload);
    else await api.addPerson(payload);
    await load();
  } catch (err) {
    reportError(err);
  }
});

$('copy-link').addEventListener('click', async (e) => {
  try {
    await navigator.clipboard.writeText($('link-url').value);
    e.currentTarget.textContent = 'Copied ✓';
  } catch {
    $('link-url').select();
    e.currentTarget.textContent = 'Press ⌘/Ctrl+C';
  }
});

boot();

/* ----------------------------------------------------------------- logins */

/**
 * Who can sign in to the dashboard, and what they can do once they have.
 *
 * Distinct from the staff list above it, and deliberately so: most people on a
 * site need no login at all — they get a crew link, which shows one job and
 * needs no password. A login is for whoever does the paperwork.
 */
async function loadLogins() {
  // On-device there is no server for a second person to sign in to, so a key
  // issued here could not be used from another phone. Saying that is better
  // than hiding the card and leaving the owner to find out by handing one over.
  if (isLocal()) {
    $('logins-card').hidden = false;
    $('add-login-btn').hidden = true;
    $('logins').innerHTML = '<div class="card-body muted">Nobody else can sign in, '
      + 'because there is nothing to sign in to — your quotes and jobs are in this '
      + 'browser, on this device.</div>';
    $('logins-note').innerHTML = 'Connect a server in <a href="index.html">Settings</a> '
      + 'and this is where you give your office their own logins, each one with its own '
      + 'key you can turn off without disturbing anyone else.';
    return;
  }

  try {
    const d = await api.listUsers();
    logins = d.users;
    fillRoles(d.roles);
    $('logins-card').hidden = false;
    renderLogins(d.you);
  } catch (err) {
    // Not fatal: the rest of the Team screen is still useful. A 503 here is the
    // Worker saying the accounts migration has not been applied — that is a
    // setup step with a sentence that fixes it, so it is shown as given.
    $('logins-card').hidden = false;
    $('add-login-btn').hidden = true;
    const setup = err instanceof ApiError && err.status === 503;
    $('logins').innerHTML = `<div class="card-body"><div class="notice notice-${setup ? 'warn' : 'bad'}">`
      + `${setup ? '' : '<strong>Could not load logins.</strong> '}${esc(err.message)}</div></div>`;
  }
}

function fillRoles(roles) {
  const sel = $('l-role');
  if (sel.options.length) return;
  sel.innerHTML = (roles || ['owner', 'office', 'viewer'])
    .map((r) => `<option value="${esc(r)}">${esc(r)}</option>`).join('');
  sel.value = 'office';
  sel.addEventListener('change', showRoleBlurb);
}

function showRoleBlurb() {
  $('l-role-blurb').textContent = ROLE_BLURB[$('l-role').value] || '';
}

function renderLogins(you) {
  $('logins').innerHTML = logins.length
    ? logins.map(loginRow).join('')
    : '<div class="card-body muted">Only you can sign in so far.</div>';

  // The built-in owner key is the Worker's own secret, not an account, so it
  // cannot appear in this list — and saying so matters, because otherwise an
  // owner who turns off every login here would reasonably expect to be locked
  // out, and hesitate to use the feature at all.
  $('logins-note').innerHTML = you && you.built_in
    ? 'You are signed in with the Worker\'s own owner key, so you are not in this '
      + 'list and cannot lock yourself out with it. Nothing you turn off here affects you.'
    : `You are signed in as <strong>${esc(you ? you.name : '')}</strong>.`;

  document.querySelectorAll('[data-login]').forEach((b) =>
    b.addEventListener('click', () => openLoginDialog(b.dataset.login)));
}

function loginRow(u) {
  const seen = u.last_seen_at
    ? `last opened the app ${formatDate(u.last_seen_at)}`
    : 'has not signed in yet';
  return `
    <div class="login-row"${u.active ? '' : ' data-off'}>
      <div>
        <div class="login-name">
          ${esc(u.name)}
          ${u.active ? '' : '<span class="tag">turned off</span>'}
        </div>
        <div class="login-meta">
          ${esc(u.role)} ·
          ${u.has_password
            ? `signs in as <strong>${esc(u.username)}</strong>${u.must_change ? ' (has not chosen their own password yet)' : ''}`
            : 'access key only — no password'} ·
          ${esc(seen)}${u.signed_in_devices ? ` · signed in on ${u.signed_in_devices} device${u.signed_in_devices === 1 ? '' : 's'}` : ''}${u.person_name ? ` · on the team as ${esc(u.person_name)}` : ''}
        </div>
      </div>
      <button class="btn btn-sm" type="button" data-login="${esc(u.id)}">manage</button>
    </div>`;
}

const loginDialog = $('login-dialog');

function openLoginDialog(id) {
  editingLogin = id || null;
  const u = id ? logins.find((x) => x.id === id) : null;

  // Credentials are set when the login is created, or deliberately replaced
  // later — not quietly editable alongside a change of name.
  $('l-credentials').hidden = !!u;
  $('l-username').value = '';
  $('l-password').value = '';
  $('l-strength').innerHTML = '';
  $('l-password-btn').hidden = !u;

  $('login-title').textContent = u ? `${u.name}'s login` : 'Give someone a login';
  $('l-name').value = u?.name || '';
  $('l-role').value = u?.role || 'office';
  showRoleBlurb();

  // Offer the team list so the log can name a real person rather than a label.
  $('l-person').innerHTML = '<option value="">Not on the team list</option>'
    + people.filter((p) => p.active)
      .map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
  $('l-person').value = '';
  $('l-person').closest('label').hidden = !!u;   // only set when creating

  loginDialog.querySelector('[value="save"]').textContent = u ? 'Save changes' : 'Create the login';
  $('l-reissue').hidden = !u;
  $('l-off').hidden = !u || !u.active;
  $('l-on').hidden = !u || u.active;
  loginDialog.showModal();
}

$('add-login-btn').addEventListener('click', () => openLoginDialog(null));

loginDialog.addEventListener('close', async () => {
  const action = loginDialog.returnValue;
  if (action === 'cancel') return;

  try {
    if (action === 'off') {
      await api.deactivateUser(editingLogin);
      banner('ok', 'That login stopped working just now. Their name stays on past work.');
      return loadLogins();
    }
    if (action === 'on') {
      await api.patchUser(editingLogin, { active: true });
      banner('ok', 'Turned back on. Their old key still works — issue a new one if you are not sure who has it.');
      return loadLogins();
    }
    if (action === 'reissue') {
      const { token } = await api.reissueToken(editingLogin);
      const u = logins.find((x) => x.id === editingLogin);
      showKey(u ? u.name : 'this login', token, 'Their previous key stopped working just now.');
      return loadLogins();
    }

    const name = $('l-name').value.trim();
    if (!name) return banner('bad', 'A name is required — the log says who did what, so it has to be a person.');
    const role = $('l-role').value;

    if (editingLogin) {
      await api.patchUser(editingLogin, { name, role });
      // A password only changes when one was actually typed, so saving a name
      // does not quietly sign everybody out.
      if ($('l-password').value) {
        if (!await setPasswordFor(editingLogin)) return;
      } else {
        banner('ok', 'Saved.');
      }
    } else {
      const username = $('l-username').value.trim();
      const password = $('l-password').value;
      const problems = [
        ...usernameProblems(username),
        ...passwordProblems(password, { name, username }),
      ];
      if (problems.length) return banner('bad', problems.map(esc).join(' '));

      const { user } = await api.createUser({
        name,
        role,
        person_id: $('l-person').value || null,
      });
      // The login exists before it has a password, so a failure here leaves a
      // login nobody can use rather than a password with no login. The former
      // is visible on this screen and fixable; the latter is neither.
      try {
        await setPassword(user.id, username, password);
      } catch (err) {
        banner('bad', `<strong>${esc(user.name)}'s login was created, but the password was not set.</strong> `
          + `${esc(err.message)} Use "Set a new password" on their row.`);
        return loadLogins();
      }
      showHandover(name, username, password);
    }
    await loadLogins();
  } catch (err) {
    reportError(err);
  }
});

/**
 * Derive and store a password for somebody else.
 *
 * The derivation happens here, in this browser, so the password itself never
 * reaches the Worker — the owner typing it is the only place it exists.
 */
async function setPassword(userId, username, password) {
  const salt = randomHex(16);
  const proof = await deriveProof(password, salt, KDF);
  await api.setUserPassword(userId, {
    username, salt, proof, kdf: kdfLabel(KDF), must_change: true,
  });
}

/** Replace an existing login's password, from the manage dialog. */
async function setPasswordFor(userId) {
  const u = logins.find((x) => x.id === userId);
  const username = ($('l-username').value.trim() || u?.username || '').trim();
  const password = $('l-password').value;
  const problems = [
    ...usernameProblems(username),
    ...passwordProblems(password, { name: u?.name || '', username }),
  ];
  if (problems.length) { banner('bad', problems.map(esc).join(' ')); return false; }
  try {
    await setPassword(userId, username, password);
    showHandover(u?.name || 'them', username, password);
    return true;
  } catch (err) {
    reportError(err);
    return false;
  }
}

let handoverText = '';

/** What to pass on. The owner typed it, so showing it back reveals nothing. */
function showHandover(name, username, password) {
  handoverText = `Username: ${username}\nPassword: ${password}`;
  $('handover').textContent = handoverText;
  $('handover-dialog').showModal();
}

/** A key is shown once, here, because only its hash is kept. */
function showKey(name, token, note) {
  $('key-for').textContent = `For ${name}. ${note}`;
  $('key-value').textContent = token;
  $('key-dialog').showModal();
}

$('copy-key').addEventListener('click', async (e) => {
  try {
    await navigator.clipboard.writeText($('key-value').textContent);
    e.currentTarget.textContent = 'Copied ✓';
  } catch {
    // Clipboard access needs a secure context and permission; selecting the
    // text is the fallback that always works.
    getSelection().selectAllChildren($('key-value'));
    e.currentTarget.textContent = 'Press ⌘/Ctrl+C';
  }
});

/* --------------------------------------------------------- password bits */

$('l-show-password').addEventListener('change', (e) => {
  $('l-password').type = e.target.checked ? 'text' : 'password';
});

/** Say what is wrong while it is being typed, not after Save. */
$('l-password').addEventListener('input', () => {
  const pw = $('l-password').value;
  const box = $('l-strength');
  if (!pw) { box.innerHTML = ''; return; }
  const problems = passwordProblems(pw, {
    name: $('l-name').value, username: $('l-username').value,
  });
  box.innerHTML = problems.length
    ? `<div class="notice notice-warn"><ul>${problems.map((p) => `<li>${esc(p)}</li>`).join('')}</ul></div>`
    : '<div class="notice notice-ok">That will do.</div>';
});

/** Opening the password half for an existing login. */
$('l-password-btn').addEventListener('click', () => {
  const u = logins.find((x) => x.id === editingLogin);
  $('l-credentials').hidden = false;
  $('l-username').value = u?.username || '';
  $('l-password').focus();
});

$('copy-handover').addEventListener('click', async (e) => {
  try {
    await navigator.clipboard.writeText(handoverText);
    e.currentTarget.textContent = 'Copied ✓';
  } catch {
    getSelection().selectAllChildren($('handover'));
    e.currentTarget.textContent = 'Press ⌘/Ctrl+C';
  }
});
