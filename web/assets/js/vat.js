import './pwa.js';
import { api, requireSession, signOut, allowed, price, formatDate, esc, ApiError } from './api.js';
// The Worker's own period arithmetic, so the period this screen asks for is
// the period the Worker thinks it was asked for.
import { vatPeriodFor, previousVatPeriod } from './worker/vat-return.js';

/**
 * The VAT return summary.
 *
 * Built around one thing it must not be mistaken for: a VAT return. Under
 * Making Tax Digital a return is filed through compatible software with
 * digital links, and this is not that. It adds up what the app knows, shows
 * its working, and is loud about the large parts of boxes 4 and 7 it cannot
 * see — because a total that looks complete and is not is the most dangerous
 * thing this screen could produce.
 */

const $ = (id) => document.getElementById(id);
let data = null;
let canEdit = false;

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
  canEdit = await allowed('money');
  await load();
}

async function load() {
  try {
    data = await api.vatReturn($('period').value || '');
    render();
  } catch (err) {
    reportError(err);
  }
}

/** The last eight periods, on whatever scheme the business is on. */
function buildPeriods(scheme) {
  const sel = $('period');
  const keep = sel.value;
  let period = vatPeriodFor(new Date().toISOString().slice(0, 10), scheme);
  const opts = [];
  for (let i = 0; i < 8; i += 1) {
    opts.push({
      value: period.start,
      label: i === 0 ? `This period — ${period.short}` : period.short,
    });
    period = previousVatPeriod(period);
  }
  sel.innerHTML = opts.map((o) => `<option value="${o.value}">${esc(o.label)}</option>`).join('');
  if (keep && opts.some((o) => o.value === keep)) sel.value = keep;
}

function render() {
  $('banner').innerHTML = '';
  $('cannot-file').innerHTML = `<strong>This is not a VAT return and cannot file one.</strong> ${esc(data.cannot_file)}`;

  if (!$('scheme').options.length) {
    $('scheme').innerHTML = Object.entries(data.schemes)
      .map(([k, s]) => `<option value="${esc(k)}">${esc(s.label)}</option>`).join('');
    buildPeriods(data.scheme);
  }
  $('scheme').value = data.scheme;
  $('scheme').disabled = !canEdit;
  $('save-scheme').hidden = !canEdit;

  if (!data.registered) {
    banner('info', '<strong>Your business is not marked as VAT registered.</strong> '
      + 'Turn it on under VAT on the <a href="cash.html">Cash screen</a> if it should be.');
  }

  $('period').insertAdjacentHTML('afterend',
    $('period-full') ? '' : '<p class="muted" id="period-full"></p>');
  $('period-full').textContent = `${data.period.label} — ${data.period.start} to ${data.period.end}.`;

  renderDeadline();
  renderBoxes();
  renderWorkings();

  $('gaps').innerHTML = `
    <div class="notice notice-warn">
      <ul>${data.not_included.map((g) => `<li>${esc(g)}</li>`).join('')}</ul>
    </div>
    <p class="muted"><strong>It also assumes:</strong></p>
    <ul class="scope-list">${data.assumptions.map((a) => `<li>${esc(a)}</li>`).join('')}</ul>`;

  $('reviewed').textContent =
    `VAT return rules last checked against HMRC guidance on ${formatDate(data.rules_reviewed)}.`;
}

function renderDeadline() {
  const d = data.deadline;
  if (!d) return;
  $('deadline-card').hidden = false;
  const tone = d.overdue ? 'bad' : d.due_soon ? 'warn' : 'ok';
  const when = d.overdue
    ? `<strong>${d.days_overdue} day${d.days_overdue === 1 ? '' : 's'} late.</strong>`
    : d.days_remaining === 0 ? '<strong>Due today.</strong>'
      : `<strong>${d.days_remaining} days left.</strong>`;
  $('deadline').innerHTML = `
    <div class="notice notice-${tone}">${when}</div>
    <div class="total-row">
      <span class="label">Return and payment both due</span>
      <span class="value">${formatDate(d.due_by)}</span>
    </div>
    <p class="muted">One calendar month and seven days after the period ends — the same date for both.</p>`;
}

function renderBoxes() {
  const b = data.boxes;
  $('box5-badge').textContent = price(b[5].value);
  $('box5-badge').className = `badge ${data.owes_hmrc ? 'badge-warn' : 'badge-ok'}`;

  $('boxes').innerHTML = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `
    <div class="total-row${n === 5 ? ' full' : ''}">
      <span class="label">${n === 5 || n === 3 ? '<strong>' : ''}Box ${n} — ${esc(b[n].label)}${n === 5 || n === 3 ? '</strong>' : ''}</span>
      <span class="value">${n === 5 ? `<strong>${price(b[n].value)}</strong>` : price(b[n].value)}</span>
    </div>`).join('')
    + `<p class="muted">Boxes 2, 8 and 9 are zero because the app holds nothing about
       Northern Ireland. If you move goods there, they are yours to fill in.</p>`;
}

function renderWorkings() {
  const w = data.workings;
  const row = (label, value, note) => `
    <div class="total-row">
      <span class="label">${esc(label)}${note ? `<br><span class="muted">${esc(note)}</span>` : ''}</span>
      <span class="value">${price(value)}</span>
    </div>`;

  $('workings').innerHTML =
    row('VAT you charged on ordinary sales', w.output_tax_on_sales,
      `${w.sales_normal} invoice${w.sales_normal === 1 ? '' : 's'}`)
    + row('VAT you account for on reverse-charged purchases', w.output_tax_self_accounted,
      `${w.purchases_reverse_charged} payment${w.purchases_reverse_charged === 1 ? '' : 's'} to subcontractors who charged you none`)
    + `<p class="muted">Those two are box 1.</p>`
    + row('…and the same amount reclaimed', w.input_tax_reclaimed_on_reverse_charge,
      'a reverse-charged purchase nets to nothing')
    + row('VAT subcontractors did charge you', w.input_tax_on_other_purchases)
    + `<p class="muted">Those two are box 4.</p>`
    + (w.sales_reverse_charged
      ? `<div class="notice notice-info">${w.sales_reverse_charged} of your sales
         ${w.sales_reverse_charged === 1 ? 'was' : 'were'} reverse-charged. Their value is in box 6,
         and none of their VAT is in box 1 — that is your customer's to declare.</div>`
      : '');
}

/* ----------------------------------------------------------------- wiring */

$('period').addEventListener('change', load);

$('save-scheme').addEventListener('click', async () => {
  try {
    await api.saveSettings({ vat_scheme: $('scheme').value });
    buildPeriods($('scheme').value);
    await load();
    banner('ok', 'Saved.');
  } catch (err) { reportError(err); }
});

$('copy-boxes').addEventListener('click', async (e) => {
  const text = [
    `VAT return figures — ${data.period.label} (${data.period.start} to ${data.period.end})`,
    `Due ${data.period.due_by}`,
    '',
    ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) =>
      `Box ${n}: ${data.boxes[n].value.toFixed(2)}  ${data.boxes[n].label}`),
    '',
    'INCOMPLETE — these come from BuilderOS only:',
    ...data.not_included.map((g) => `- ${g}`),
  ].join('\n');
  try {
    await navigator.clipboard.writeText(text);
    e.currentTarget.textContent = 'Copied ✓';
  } catch {
    e.currentTarget.textContent = 'Could not copy';
  }
});

boot();
