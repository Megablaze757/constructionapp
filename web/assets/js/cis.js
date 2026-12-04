import './pwa.js';
import { api, requireSession, signOut, allowed, price, formatDate, esc, ApiError } from './api.js';
// The Worker's own tax-month arithmetic, so the month this screen asks for is
// the month the Worker thinks it asked for. A proxy date — "the 20th of the
// calendar month" — is wrong for the first five days of every month, when the
// tax month running is still the previous one.
import { taxMonthFor, previousTaxMonth } from './worker/cis.js';

/**
 * The Construction Industry Scheme screen.
 *
 * Built around the deadline rather than the data, because that is what the job
 * is: on the 19th you owe HMRC a return, each subcontractor a statement, and
 * the money. The arithmetic is done on the Worker (worker/src/cis.js) so the
 * figures here are the same ones the statement carries.
 */

const $ = (id) => document.getElementById(id);
let data = null;        // the current month's return
let people = [];        // everyone, with their CIS standing
let statuses = {};
let editingPerson = null;
let canSetRates = false;

const banner = (kind, html) =>
  ($('banner').innerHTML = `<div class="card"><div class="card-body"><div class="notice notice-${kind}">${html}</div></div></div>`);

function reportError(err) {
  if (err instanceof ApiError && err.status === 401) signOut();
  banner('bad', err instanceof ApiError && err.status === 401
    ? '<strong>That login is no longer accepted.</strong> <a href="login.html">Sign in again</a>.'
    : `<strong>Error.</strong> ${esc(err.message)}`);
}

const monthParam = () => $('month').value || '';

async function boot() {
  if (!await requireSession()) return;
  canSetRates = await allowed('money');
  buildMonths();
  await load();
}

/** The last twelve tax months, named the way HMRC names them. */
function buildMonths() {
  const sel = $('month');
  const today = new Date().toISOString().slice(0, 10);

  let period = taxMonthFor(today);
  const opts = [];
  for (let i = 0; i < 12; i++) {
    // Any date inside the period identifies it; its own start is the safest,
    // because it is in the period by definition.
    opts.push({
      value: period.start,
      label: i === 0 ? `This month — ${period.label}` : period.label,
    });
    period = previousTaxMonth(period);
  }
  sel.innerHTML = opts.map((o) =>
    `<option value="${o.value}">${esc(o.label)}</option>`).join('');
  sel.addEventListener('change', load);
}

async function load() {
  try {
    data = await api.cis(monthParam());
    people = (await api.cisPeople()).people;
    statuses = data.statuses;
    render();
  } catch (err) {
    reportError(err);
  }
}

function render() {
  $('banner').innerHTML = '';
  renderDeadlines();
  $('period-note').textContent =
    `${data.period.label}. A payment belongs to the month it was paid in, not the month it was invoiced.`;
  renderReturn();
  renderPayments();
  renderPeople();
  $('employer-ref').value = data.employer_reference || '';
  $('employer-ref').disabled = !canSetRates;
  $('save-settings').hidden = !canSetRates;
  $('add-payment-btn').hidden = false;
  $('disclaimer').textContent = data.disclaimer;
  $('reviewed').textContent = `CIS rules last checked against HMRC guidance on ${formatDate(data.rules_reviewed)}.`;
}

function renderDeadlines() {
  const d = data.deadlines;
  if (!d) return;
  const card = $('deadline-card');
  card.hidden = false;

  const tone = d.return.overdue ? 'bad' : d.return.due_soon ? 'warn' : 'ok';
  const when = d.return.overdue
    ? `<strong>${d.return.days_overdue} day${d.return.days_overdue === 1 ? '' : 's'} late.</strong>
       HMRC charges a penalty from the first day.`
    : d.return.days_remaining === 0
      ? '<strong>Due today.</strong>'
      : `<strong>${d.return.days_remaining} days left.</strong>`;

  // Three separate facts on three lines. At phone width one long sentence
  // wraps into fragments that start with a semicolon, which reads as a bug.
  card.innerHTML = `
    <div class="notice notice-${tone}">${when}</div>
    <div class="total-row">
      <span class="label">Return to HMRC</span>
      <span class="value">${formatDate(d.return.due_by)}</span>
    </div>
    <div class="total-row">
      <span class="label">Statements to your subcontractors</span>
      <span class="value">${formatDate(d.statements.due_by)}</span>
    </div>
    <div class="total-row">
      <span class="label">The money, paying online</span>
      <span class="value">${formatDate(d.payment.due_by)}</span>
    </div>
    ${data.nil_return ? `
      <p class="muted">
        No payments this month. That still needs a <strong>nil return</strong> —
        not filing one is penalised exactly as a missed return is.
      </p>` : ''}`;
}

function renderReturn() {
  const rows = data.rows;
  $('total-badge').textContent = price(data.totals.deduction);
  $('total-badge').className = `badge ${data.totals.deduction > 0 ? 'badge-warn' : 'badge-ok'}`;

  $('return-rows').innerHTML = rows.length ? rows.map((r) => `
    <div class="line">
      <div class="line-desc">
        <span>${esc(r.name)}</span>
        <span class="tag">${esc(r.status_label)}</span>
        ${r.missing.length ? '<span class="tag tag-ai">needs attention</span>' : ''}
      </div>
      <div class="line-price">${price(r.deduction)}</div>
      <div class="line-qty">
        ${r.payments} payment${r.payments === 1 ? '' : 's'} ·
        gross ${price(r.gross)}${r.materials ? ` · materials ${price(r.materials)}` : ''} ·
        labour ${price(r.liable)}
      </div>
      <div class="line-actions">
        <button class="btn btn-sm" type="button" data-statement="${esc(r.person_id)}">statement</button>
      </div>
    </div>`).join('')
    : '<div class="card-body muted">No payments to subcontractors this month.</div>';

  $('return-totals').innerHTML = `
    <div class="total-row"><span class="label">Paid to subcontractors (excl. VAT)</span><span class="value">${price(data.totals.gross)}</span></div>
    <div class="total-row"><span class="label">Of which materials</span><span class="value">${price(data.totals.materials)}</span></div>
    <div class="total-row"><span class="label">Labour — the amount deducted from</span><span class="value">${price(data.totals.liable)}</span></div>
    <div class="total-row"><span class="label"><strong>Owed to HMRC</strong></span><span class="value"><strong>${price(data.totals.deduction)}</strong></span></div>`;

  $('blockers-card').hidden = !data.blockers.length;
  $('blockers').innerHTML = data.blockers.length
    ? `<div class="notice notice-warn"><strong>HMRC will reject the return without these.</strong><ul>${
      data.blockers.map((b) => `<li>${esc(b)}</li>`).join('')}</ul></div>`
    : '';

  $('excluded-card').hidden = !data.excluded.length;
  $('excluded').innerHTML = data.excluded.map((r) => `
    <div class="line">
      <div class="line-desc"><span>${esc(r.name)}</span><span class="tag">outside the scheme</span></div>
      <div class="line-price">${price(r.gross)}</div>
      <div class="line-qty">${r.payments} payment${r.payments === 1 ? '' : 's'}, nothing deducted</div>
    </div>`).join('');

  document.querySelectorAll('[data-statement]').forEach((b) =>
    b.addEventListener('click', () => showStatement(b.dataset.statement)));
}

function renderPayments() {
  const byId = new Map(people.map((p) => [p.id, p]));
  $('payments').innerHTML = data.payments.length ? data.payments.map((p) => `
    <div class="line">
      <div class="line-desc">
        <span>${esc(byId.get(p.person_id)?.name || 'Unknown')}</span>
        ${p.invoice_ref ? `<span class="tag">${esc(p.invoice_ref)}</span>` : ''}
      </div>
      <div class="line-price">${price(p.net_paid)}</div>
      <div class="line-qty">
        ${formatDate(p.paid_on)} · gross ${price(p.gross)}${p.materials ? ` · materials ${price(p.materials)}` : ''} ·
        deducted ${price(p.deduction)} at ${Math.round(p.rate * 100)}%
      </div>
      <div class="line-actions">
        <button class="btn btn-sm btn-danger" type="button" data-del="${esc(p.id)}">remove</button>
      </div>
    </div>`).join('')
    : '<div class="card-body muted">Nothing recorded for this month.</div>';

  document.querySelectorAll('[data-del]').forEach((b) =>
    b.addEventListener('click', () => removePayment(b.dataset.del)));
}

function renderPeople() {
  const subs = people.filter((p) => p.kind === 'subcontractor' || p.cis_status !== 'none');
  $('people').innerHTML = subs.length ? subs.map((p) => `
    <div class="line">
      <div class="line-desc">
        <span>${esc(p.name)}</span>
        ${p.status_is_assumed ? '<span class="tag tag-ai">not set — assuming 20%</span>' : ''}
      </div>
      <div class="line-price">${Math.round((statuses[p.cis_status]?.rate ?? 0) * 100)}%</div>
      <div class="line-qty">
        ${esc(statuses[p.cis_status]?.label || p.cis_status)}${p.utr ? ` · UTR ${esc(p.utr)}` : ' · no UTR'}
      </div>
      <div class="line-actions">
        ${canSetRates ? `<button class="btn btn-sm" type="button" data-status="${esc(p.id)}">set</button>` : ''}
      </div>
    </div>`).join('')
    : '<div class="card-body muted">No subcontractors on the team list yet.</div>';

  document.querySelectorAll('[data-status]').forEach((b) =>
    b.addEventListener('click', () => openStatus(b.dataset.status)));
}

/* ------------------------------------------------------------- payments */

const payDialog = $('payment-dialog');

$('add-payment-btn').addEventListener('click', () => {
  const subs = people.filter((p) => p.kind === 'subcontractor' || p.cis_status !== 'none');
  if (!subs.length) {
    return banner('warn', 'Add a subcontractor on the <a href="team.html">Team screen</a> first.');
  }
  $('pay-person').innerHTML = subs.map((p) =>
    `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
  $('pay-date').value = new Date().toISOString().slice(0, 10);
  for (const id of ['pay-gross', 'pay-materials', 'pay-levy', 'pay-vat']) {
    $(id).value = id === 'pay-gross' ? '' : '0';
  }
  $('pay-ref').value = '';
  onPayChange();
  payDialog.showModal();
});

/** Show the sum as it is typed, so the deduction is never a surprise. */
function onPayChange() {
  const p = people.find((x) => x.id === $('pay-person').value);
  if (!p) return;
  const rate = statuses[p.cis_status]?.rate ?? 0.2;
  $('pay-status').innerHTML = `${esc(statuses[p.cis_status]?.label || '')}`
    + (p.status_is_assumed ? ' — <strong>not set, so this is an assumption</strong>' : '');
  $('pay-materials-vat').textContent = p.vat_registered
    ? 'They are VAT registered, so enter their materials cost excluding VAT.'
    : 'They are not VAT registered, so enter what they actually paid, including VAT.';

  const n = (id) => Number($(id).value) || 0;
  const gross = n('pay-gross');
  const outside = n('pay-materials') + n('pay-levy');
  $('pay-evidence-row').hidden = n('pay-materials') <= 0;

  if (!gross) { $('pay-preview').textContent = 'Enter the invoice total to see the deduction.'; return; }
  if (outside > gross) {
    $('pay-preview').innerHTML = '<strong>Materials are more than the invoice total.</strong> '
      + 'Check which of the two figures includes VAT.';
    return;
  }
  const liable = gross - outside;
  const deduction = Math.round(liable * rate * 100) / 100;
  $('pay-preview').innerHTML = `
    Liable to deduction: <strong>${price(liable)}</strong> ·
    deducted at ${Math.round(rate * 100)}%: <strong>${price(deduction)}</strong> ·
    they receive <strong>${price(gross + n('pay-vat') - deduction)}</strong>`;
}

for (const id of ['pay-person', 'pay-gross', 'pay-materials', 'pay-levy', 'pay-vat']) {
  $(id).addEventListener('input', onPayChange);
  $(id).addEventListener('change', onPayChange);
}
$('pay-date').addEventListener('change', () => {
  $('pay-month').textContent = $('pay-date').value
    ? `Goes on the return for the tax month containing ${formatDate($('pay-date').value)}.` : '';
});

payDialog.addEventListener('close', async () => {
  if (payDialog.returnValue !== 'save') return;
  try {
    const { workings } = await api.recordCisPayment({
      person_id: $('pay-person').value,
      paid_on: $('pay-date').value,
      invoice_ref: $('pay-ref').value.trim() || null,
      gross: Number($('pay-gross').value) || 0,
      materials: Number($('pay-materials').value) || 0,
      citb_levy: Number($('pay-levy').value) || 0,
      vat: Number($('pay-vat').value) || 0,
      materials_evidence: $('pay-evidence').value,
    });
    banner('ok', `<strong>Recorded.</strong><br>${workings.map(esc).join('<br>')}`);
    await load();
  } catch (err) {
    reportError(err);
  }
});

async function removePayment(id) {
  // A wrong figure on a filed return is worse than a missing one, so removing
  // is offered — but it is a real deletion of a tax record, so it is confirmed.
  if (!confirm('Remove this payment from the return? If you have already filed, you will need to amend it with HMRC.')) return;
  try {
    await api.deleteCisPayment(id);
    await load();
  } catch (err) {
    reportError(err);
  }
}

/* --------------------------------------------------------------- status */

const statusDialog = $('status-dialog');

function openStatus(personId) {
  editingPerson = people.find((p) => p.id === personId);
  if (!editingPerson) return;
  $('status-title').textContent = `${editingPerson.name} — CIS status`;
  $('st-status').innerHTML = Object.entries(statuses).map(([k, v]) =>
    `<option value="${esc(k)}">${esc(v.label)}</option>`).join('');
  $('st-status').value = editingPerson.cis_status;
  $('st-utr').value = editingPerson.utr || '';
  $('st-verif').value = editingPerson.verification_number || '';
  $('st-trading').value = editingPerson.trading_name || '';
  $('st-vat').checked = !!editingPerson.vat_registered;
  onStatusChange();
  statusDialog.showModal();
}

function onStatusChange() {
  const k = $('st-status').value;
  $('st-blurb').textContent = {
    none: 'Not a CIS subcontractor — your own staff, or work that is not construction. Their payments stay off the return.',
    gross: 'HMRC verified them for gross payment. Nothing is deducted, but the payments are still declared.',
    net: 'Registered and matched at verification. 20% of the labour.',
    unregistered: 'Not registered, or HMRC could not match them. 30% of the labour, and you need the verification number.',
  }[k] || '';
  $('st-verif').closest('label').hidden = k !== 'unregistered';
}
$('st-status').addEventListener('change', onStatusChange);

statusDialog.addEventListener('close', async () => {
  if (statusDialog.returnValue !== 'save') return;
  try {
    await api.setCisStatus(editingPerson.id, {
      cis_status: $('st-status').value,
      utr: $('st-utr').value.trim() || null,
      verification_number: $('st-verif').value.trim() || null,
      trading_name: $('st-trading').value.trim() || null,
      vat_registered: $('st-vat').checked,
    });
    await load();
  } catch (err) {
    reportError(err);
  }
});

/* ----------------------------------------------------------- statements */

let statementText = '';

async function showStatement(personId) {
  try {
    const { statement: s } = await api.cisStatement(personId, monthParam());
    statementText = [
      'PAYMENT AND DEDUCTION STATEMENT',
      `Contractor: ${s.contractor.name}`,
      `Employer reference: ${s.contractor.employer_reference || '(not set)'}`,
      `Tax month ending: ${s.tax_month_ends}`,
      '',
      `Subcontractor: ${s.subcontractor.name}`,
      `UTR: ${s.subcontractor.utr || '(not set)'}`,
      ...(s.subcontractor.verification_number ? [`Verification number: ${s.subcontractor.verification_number}`] : []),
      '',
      `Gross amount paid (excluding VAT): £${s.gross.toFixed(2)}`,
      `Cost of materials: £${s.materials.toFixed(2)}`,
      `Amount liable to deduction: £${s.liable.toFixed(2)}`,
      `Amount deducted: £${s.deduction.toFixed(2)}`,
      `Net paid: £${s.net_paid.toFixed(2)}`,
    ].join('\n');

    $('statement-body').innerHTML = `
      ${s.missing.length ? `<div class="notice notice-warn"><strong>Incomplete.</strong>
        They need this to claim the deduction back, so these have to be filled in first:
        <ul>${s.missing.map((m) => `<li>${esc(m)}</li>`).join('')}</ul></div>` : ''}
      <div class="total-row"><span class="label">Subcontractor</span><span class="value">${esc(s.subcontractor.name)}</span></div>
      <div class="total-row"><span class="label">UTR</span><span class="value">${esc(s.subcontractor.utr || '—')}</span></div>
      <div class="total-row"><span class="label">Tax month ending</span><span class="value">${formatDate(s.tax_month_ends)}</span></div>
      <div class="total-row"><span class="label">Gross paid (excl. VAT)</span><span class="value">${price(s.gross)}</span></div>
      <div class="total-row"><span class="label">Cost of materials</span><span class="value">${price(s.materials)}</span></div>
      <div class="total-row"><span class="label">Liable to deduction</span><span class="value">${price(s.liable)}</span></div>
      <div class="total-row"><span class="label"><strong>Deducted</strong></span><span class="value"><strong>${price(s.deduction)}</strong></span></div>
      <div class="total-row"><span class="label">Net paid</span><span class="value">${price(s.net_paid)}</span></div>
      <p class="muted">Due to them by ${formatDate(s.period.statement_due_by)}.</p>`;
    $('statement-dialog').showModal();
  } catch (err) {
    reportError(err);
  }
}

$('copy-statement').addEventListener('click', async (e) => {
  try {
    await navigator.clipboard.writeText(statementText);
    e.currentTarget.textContent = 'Copied ✓';
  } catch {
    e.currentTarget.textContent = 'Could not copy';
  }
});
$('print-statement').addEventListener('click', () => window.print());

/* ----------------------------------------------------------- settings */

$('save-settings').addEventListener('click', async () => {
  try {
    await api.saveSettings({ employer_reference: $('employer-ref').value.trim() });
    banner('ok', 'Saved. It will appear on every statement from now on.');
    await load();
  } catch (err) {
    reportError(err);
  }
});

boot();
