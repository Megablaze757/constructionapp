import './pwa.js';
import { api, requireSession, signOut, price, formatDate, esc, ApiError } from './api.js';

const $ = (id) => document.getElementById(id);
let invoices = [];
let jobs = [];
let payingId = null;

const banner = (kind, html) =>
  ($('banner').innerHTML = `<div class="card"><div class="card-body"><div class="notice notice-${kind}">${html}</div></div></div>`);

function reportError(err) {
  if (err instanceof ApiError && err.status === 401) signOut();
  banner('bad', err instanceof ApiError && err.status === 401
    ? '<strong>That login is no longer accepted.</strong> <a href="login.html">Sign in again</a>.'
    : `<strong>Error.</strong> ${esc(err.message)}`);
}

const CHASE_LABEL = {
  friendly_reminder: 'friendly reminder',
  firm_reminder: 'firmer reminder',
  escalate_to_owner: 'needs you',
};

async function boot() {
  if (!await requireSession()) return;
  try {
    [{ jobs }] = await Promise.all([api.listJobs()]);
  } catch { /* the invoice form can still work unlinked */ }
  await load();
}

async function load() {
  try {
    const cash = await api.cash();
    invoices = cash.invoices;
    render(cash);
  } catch (err) {
    reportError(err);
  }
}

function render(cash) {
  const overdue = cash.overdue_amount > 0;
  $('summary').innerHTML = `
    <div class="total-row">
      <span class="label">Owed to you</span>
      <span class="value">${price(cash.outstanding)}</span>
    </div>
    <div class="total-row">
      <span class="label">Overdue</span>
      <span class="badge ${overdue ? 'badge-bad' : 'badge-ok'}">
        ${price(cash.overdue_amount)}${cash.overdue_count ? ` · ${cash.overdue_count} invoice${cash.overdue_count > 1 ? 's' : ''}` : ''}
      </span>
    </div>
    ${cash.oldest_overdue_days
      ? `<div class="notice notice-bad">Your oldest unpaid invoice is <strong style="display:inline">${cash.oldest_overdue_days} days</strong> past its due date.</div>`
      : '<div class="notice notice-ok">Nothing overdue.</div>'}
    <div class="aging">
      ${Object.entries(cash.aging).map(([bucket, b]) => `
        <div class="aging-cell ${b.amount > 0 && bucket !== 'current' ? 'is-late' : ''}">
          <span class="aging-label">${bucket === 'current' ? 'not yet due' : `${bucket} days`}</span>
          <span class="aging-amount">${price(b.amount)}</span>
        </div>`).join('')}
    </div>
    ${cash.draft_count ? `<p class="muted" style="margin:0">${cash.draft_count} draft invoice${cash.draft_count > 1 ? 's' : ''} not sent yet — nobody owes you for those.</p>` : ''}`;

  $('chase-card').hidden = !cash.needs_chasing.length;
  $('chase').innerHTML = cash.needs_chasing.map((n) => `
    <div class="line">
      <div class="line-desc"><span>${esc(n.client_name)}</span>
        <span class="tag tag-ai">${esc(CHASE_LABEL[n.chase_stage] || n.chase_stage)}</span>
      </div>
      <div class="line-price">${price(n.outstanding)}</div>
      <div class="line-qty">${esc(n.number)} · ${n.days_overdue} days overdue</div>
    </div>`).join('');

  $('invoices').innerHTML = invoices.length
    ? invoices.map(invoiceRow).join('')
    : '<div class="card-body muted">No invoices yet.</div>';

  document.querySelectorAll('[data-pay]').forEach((b) =>
    b.addEventListener('click', () => openPayment(b.dataset.pay)));
  document.querySelectorAll('[data-send]').forEach((b) =>
    b.addEventListener('click', () => setStatus(b.dataset.send, 'sent')));
}

/**
 * What the invoice says about VAT, in the list.
 *
 * An invoice raised before VAT was set up has no treatment recorded, and says
 * nothing rather than implying there was no VAT on it.
 */
function vatNote(i) {
  if (!i.vat) return '';
  if (i.vat.treatment === 'reverse_charge') {
    return ` (net; ${price(i.vat.vat)} VAT for them to account for)`;
  }
  if (i.vat.treatment === 'normal' && i.vat.vat > 0) {
    return ` (incl. ${price(i.vat.vat)} VAT)`;
  }
  return '';
}

function invoiceRow(i) {
  const cls = i.settled ? 'badge-ok' : i.overdue ? 'badge-bad' : 'badge-warn';
  const state = i.settled ? 'paid'
    : i.status === 'draft' ? 'draft'
      : i.overdue ? `${i.days_overdue}d overdue` : 'awaiting payment';
  return `
    <div class="line">
      <div class="line-desc">
        <span>${esc(i.client_name)}</span>
        <span class="badge ${cls}">${esc(state)}</span>
        ${i.part_paid ? '<span class="tag">part paid</span>' : ''}
        ${i.vat && i.vat.treatment === 'reverse_charge' ? '<span class="tag">reverse charge</span>' : ''}
      </div>
      <div class="line-price">${price(i.outstanding || i.amount)}</div>
      <div class="line-qty">
        ${esc(i.number)} · ${price(i.amount)}${vatNote(i)}
        ${i.due_on ? ` · due ${esc(formatDate(i.due_on))}` : ''}
        ${i.site_address ? ` · ${esc(i.site_address)}` : ''}
      </div>
      <div class="line-actions">
        ${i.status === 'draft' ? `<button class="btn btn-sm btn-primary" data-send="${esc(i.id)}" type="button">Mark sent</button>` : ''}
        ${!i.settled && i.status !== 'draft' ? `<button class="btn btn-sm" data-pay="${esc(i.id)}" type="button">Record payment</button>` : ''}
        ${!i.settled && i.status !== 'draft' ? `<button class="btn btn-sm btn-whatsapp" data-chase-wa="${esc(i.id)}" data-client="${esc(i.client_name)}" data-num="${esc(i.number)}" data-due="${esc(price(i.outstanding || i.amount))}" type="button" style="padding:4px 10px; font-size:12px; min-height:36px;">💬 WhatsApp Chase</button>` : ''}
      </div>
    </div>`;
}

async function setStatus(id, status) {
  try {
    await api.patchInvoice(id, { status });
    await load();
  } catch (err) { reportError(err); }
}

/* ------------------------------------------------------------- payments */

const paymentDialog = $('payment-dialog');

function openPayment(id) {
  payingId = id;
  const i = invoices.find((x) => x.id === id);
  $('pay-detail').textContent = `${i.number} — ${price(i.amount)}, ${price(i.outstanding)} still outstanding.`;
  $('pay-amount').value = i.amount_paid || '';
  paymentDialog.showModal();
}

paymentDialog.addEventListener('close', async () => {
  const action = paymentDialog.returnValue;
  if (action === 'cancel') return;
  try {
    if (action === 'full') await api.patchInvoice(payingId, { status: 'paid' });
    else {
      const amt = Number($('pay-amount').value);
      if (!Number.isFinite(amt) || amt < 0) return banner('bad', 'Enter an amount.');
      await api.patchInvoice(payingId, { amount_paid: amt });
    }
    await load();
  } catch (err) { reportError(err); }
});

/* -------------------------------------------------------------- new invoice */

const invoiceDialog = $('invoice-dialog');

$('add-btn').addEventListener('click', () => {
  $('i-vat-block').hidden = !vatCfg.registered;
  $('i-job').innerHTML = '<option value="">Not linked to a job</option>'
    + jobs.map((j) => `<option value="${esc(j.id)}">${esc(j.client_name)} — ${esc(j.site_address || j.job_type)}</option>`).join('');
  $('i-client').value = '';
  $('i-amount').value = '';
  $('i-due').value = '';
  $('i-sent').checked = true;
  $('i-customer-vat').checked = false;
  $('i-customer-cis').checked = false;
  $('i-customer-vatno').value = '';
  $('i-reason').value = '';
  onVatChange();
  invoiceDialog.showModal();
});

// Picking a job fills in the client and the amount still unbilled.
$('i-job').addEventListener('change', () => {
  const job = jobs.find((j) => j.id === $('i-job').value);
  if (!job) return;
  $('i-client').value = job.client_name;
  if (!$('i-amount').value) $('i-amount').value = job.budget_baseline || '';
});

invoiceDialog.addEventListener('close', async () => {
  if (invoiceDialog.returnValue !== 'save') return;
  const net = Number($('i-amount').value);
  if (!Number.isFinite(net) || net <= 0) return banner('bad', 'Enter the invoice amount.');
  if (!$('i-client').value.trim() && !$('i-job').value) return banner('bad', 'Enter a client name.');

  try {
    const res = await api.createInvoice({
      job_id: $('i-job').value || null,
      client_name: $('i-client').value.trim(),
      net,
      due_on: $('i-due').value.trim() || null,
      status: $('i-sent').checked ? 'sent' : 'draft',
      vat_rate_key: $('i-rate').value || 'standard',
      customer_vat_registered: $('i-customer-vat').checked,
      customer_cis_registered: $('i-customer-vat').checked && $('i-customer-cis').checked,
      customer_vat_number: $('i-customer-vatno').value.trim() || null,
      not_reverse_charge_reason: $('i-reason').value || null,
    });
    // The treatment is the part worth confirming out loud: the owner has just
    // made a tax decision, and this is the moment to see what it was.
    if (res.vat && res.vat.treatment !== 'none') {
      banner(res.blockers?.length ? 'warn' : 'ok',
        `<strong>${res.vat.reverse_charge ? 'Reverse charge' : `VAT at ${Math.round(res.vat.rate * 100)}%`}.</strong> `
        + `${esc(res.vat.because)}`
        + (res.blockers?.length ? `<br><strong>Before it goes out:</strong> ${res.blockers.map(esc).join('; ')}.` : ''));
    }
    await load();
  } catch (err) { reportError(err); }
});

boot();

/* ------------------------------------------------------------------- CIS */

/**
 * The month's CIS position, on the screen the owner already opens for money.
 *
 * Here rather than only on its own page because the deadline is the point: a
 * return is due on the 19th whether or not anybody thought to go looking for
 * it, and it is the one date in this app that carries a penalty.
 */
async function loadCis() {
  try {
    const d = await api.cis();
    const card = $('cis-card');
    const owed = d.totals.deduction;
    const due = d.deadlines?.return;
    card.hidden = false;

    $('cis-badge').textContent = price(owed);
    $('cis-badge').className = `badge ${due?.overdue ? 'badge-bad' : due?.due_soon ? 'badge-warn' : 'badge-ok'}`;

    const when = !due ? ''
      : due.overdue
        ? `<div class="notice notice-bad"><strong>Your ${esc(d.period.label)} return is ${due.days_overdue} day${due.days_overdue === 1 ? '' : 's'} late.</strong> HMRC charges a penalty from the first day.</div>`
        : due.due_soon
          ? `<div class="notice notice-warn"><strong>Due in ${due.days_remaining} day${due.days_remaining === 1 ? '' : 's'}</strong>, on ${formatDate(due.due_by)}.</div>`
          : '';

    $('cis-summary').innerHTML = `
      ${when}
      <div class="total-row">
        <span class="label">${esc(d.period.label)}</span>
        <span class="value">${d.nil_return ? 'nil return' : `${d.totals.subcontractors} subcontractor${d.totals.subcontractors === 1 ? '' : 's'}`}</span>
      </div>
      <div class="total-row">
        <span class="label">Owed to HMRC</span>
        <span class="value">${price(owed)}</span>
      </div>
      ${d.blockers.length
        ? `<p class="muted">${d.blockers.length} thing${d.blockers.length === 1 ? '' : 's'} to fix before you can file.</p>`
        : ''}`;
  } catch {
    // A money screen that will not load because of a side panel is worse than
    // one without the panel, so this stays quiet and leaves the card hidden.
  }
}

loadCis();

/* ------------------------------------------------------------------- VAT */

/**
 * The VAT half of this screen.
 *
 * The decision is made on the Worker (worker/src/vat.js) so there is one
 * answer rather than two. What happens here is asking the questions it needs,
 * and showing the answer before the invoice exists rather than after — because
 * the owner is making a tax decision, and a number appearing with no
 * explanation is how the wrong one gets made twice.
 */
let vatCfg = { registered: false, rates: {}, reasons: {} };

async function loadVat() {
  try {
    vatCfg = await api.vat();
  } catch {
    return;   // the rest of the cash screen is still useful
  }
  $('vat-registered').checked = vatCfg.registered;
  $('vat-number').value = vatCfg.vat_number || '';
  $('vat-number-row').hidden = !vatCfg.registered;
  $('vat-note').textContent = vatCfg.registered
    ? vatCfg.disclaimer
    : 'While this is off, no invoice carries VAT and the reverse charge never comes up.';

  // The return's headline, where the owner already looks for money. Quiet
  // when it cannot be produced, because a zero here would be a claim.
  if (vatCfg.registered) {
    try {
      const r = await api.vatReturn();
      $('vat-return-link').hidden = false;
      $('vat-return-period').textContent = `${r.period.label} — due ${formatDate(r.period.due_by)}`;
      $('vat-return-box5').textContent =
        `${price(r.boxes[5].value)} ${r.owes_hmrc ? 'to pay' : 'to reclaim'}`;
    } catch { /* the figures are a nicety; the VAT switch above is the point */ }
  } else {
    $('vat-return-link').hidden = true;
  }

  $('i-rate').innerHTML = Object.entries(vatCfg.rates)
    .map(([k, r]) => `<option value="${esc(k)}">${esc(r.label)}</option>`).join('');
  $('i-reason').innerHTML = '<option value="">No — apply the reverse charge</option>'
    + Object.entries(vatCfg.reasons)
      .filter(([k]) => k !== 'not_vat_registered' && k !== 'not_cis')
      .map(([k, label]) => `<option value="${esc(k)}">${esc(label)}</option>`).join('');
}

$('vat-registered').addEventListener('change', () => {
  $('vat-number-row').hidden = !$('vat-registered').checked;
});

$('save-vat').addEventListener('click', async () => {
  try {
    await api.saveSettings({
      vat_registered: $('vat-registered').checked ? '1' : '0',
      vat_number: $('vat-number').value.trim(),
    });
    await loadVat();
    banner('ok', 'Saved. Invoices from here on will be treated accordingly.');
  } catch (err) { reportError(err); }
});

/**
 * Work the treatment out as the questions are answered.
 *
 * This repeats the Worker's rules, which is a duplication worth being honest
 * about: it exists so the owner sees the answer before committing, and the
 * Worker's is the one that counts. The invoice is created from the Worker's
 * decision, never from this.
 */
function onVatChange() {
  if (!vatCfg.registered) return;
  const rateKey = $('i-rate').value || 'standard';
  const spec = vatCfg.rates[rateKey] || {};
  $('i-rate-blurb').textContent = spec.blurb || '';

  const customerVat = $('i-customer-vat').checked;
  $('i-cis-row').hidden = !customerVat;
  $('i-customer-vatno-row').hidden = !customerVat;
  const inChain = customerVat && $('i-customer-cis').checked && spec.reverse_chargeable;
  $('i-reason-row').hidden = !inChain;

  const net = Number($('i-amount').value) || 0;
  const vat = Math.round(net * (spec.rate ?? 0) * 100) / 100;
  const reverse = inChain && !$('i-reason').value;

  if (!net) { $('i-vat-preview').textContent = 'Enter the amount to see the VAT.'; return; }
  $('i-vat-preview').innerHTML = reverse
    ? `<strong>Reverse charge.</strong> You show VAT of ${price(vat)} but do not charge it — `
      + `they pay it to HMRC. They owe you <strong>${price(net)}</strong>.`
    : (spec.rate
      ? `VAT at ${Math.round(spec.rate * 100)}%: ${price(vat)}. They owe you <strong>${price(net + vat)}</strong>.`
      : `No VAT on this one. They owe you <strong>${price(net)}</strong>.`);
}

for (const id of ['i-rate', 'i-customer-vat', 'i-customer-cis', 'i-reason', 'i-amount']) {
  $(id).addEventListener('change', onVatChange);
  $(id).addEventListener('input', onVatChange);
}

loadVat();
