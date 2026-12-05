const byId = id => document.getElementById(id);
const names = { monthly: 'Former monthly subscribers', annual: 'Former annual subscribers' };
const statusLabels = {
  eligible: 'Eligible', opted_out: 'Opted out', consent_missing: 'Consent missing',
  active: 'Already subscribed', no_cancellation: 'No canceled plan',
  outside_window: 'Outside 30-day window', unsupported_plan: 'Unsupported plan'
};
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const state = {
  workspace: 'campaign', invoice: null, step: 0, campaign: null, audience: null, days: 30, segments: Object.keys(names),
  discounts: {}, dirty: false, billing: null, approvedRefresh: false
};

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

async function api(path, body) {
  const options = body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  };
  const response = await fetch(path, options);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Something went wrong. Try again.');
  return result;
}

const campaignApi = (suffix = '', body) => api('/api/campaign' + suffix, body);
const approved = () => state.campaign?.status === 'approved';
const currentDraft = () => state.campaign && !state.dirty;

function showNotice(message, error = false) {
  const notice = byId('notice');
  notice.textContent = message;
  notice.hidden = !message;
  notice.classList.toggle('error', error);
}

async function run(button, action) {
  showNotice('');
  button.disabled = true;
  try {
    await action();
  } catch (error) {
    showNotice(error.message, true);
  } finally {
    button.disabled = false;
    updateActions();
  }
}

function money(amount, currency) {
  const formatter = new Intl.NumberFormat(undefined, { style: 'currency', currency });
  return formatter.format(amount / 10 ** formatter.resolvedOptions().maximumFractionDigits);
}

function matchingRows() {
  const cutoff = Math.floor(Date.now() / 1000) - state.days * 86400;
  return (state.audience ?? []).filter(row => row.status === 'eligible' && row.canceledAt >= cutoff);
}

function targetCount() {
  return matchingRows().filter(row => state.segments.includes(row.persona)).length;
}

function renderAudience() {
  if (!state.audience) return;
  const totals = { eligible: 0, opted_out: 0 };
  for (const row of state.audience) {
    if (row.status in totals) totals[row.status]++;
  }
  byId('audience-stats').replaceChildren(...[
    ['Stripe subscribers', state.audience.length], ['Eligible in last 30 days', totals.eligible], ['Marketing opt-outs', totals.opted_out]
  ].map(([label, value]) => {
    const card = element('div', undefined, 'metric');
    card.append(element('strong', value), element('span', label));
    return card;
  }));
  const query = byId('search').value.trim().toLowerCase();
  const rows = state.audience.filter(row => [row.name, row.email].some(value => value?.toLowerCase().includes(query)));
  byId('audience-status').textContent = rows.length ? '' : 'No subscribers found.';
  byId('subscribers').hidden = !rows.length;
  byId('subscriber-rows').replaceChildren(...rows.map(row => {
    const tr = document.createElement('tr');
    const identity = element('td', row.name || row.email);
    if (row.name) identity.append(element('span', row.email, 'subtle'));
    const plan = row.persona ? names[row.persona].replace('Former ', '').replace(' subscribers', '') : '—';
    const detail = row.currency && row.renewalAmount ? `${plan} · ${money(row.renewalAmount, row.currency)} ${row.currency.toUpperCase()}` : plan;
    const eligibility = document.createElement('td');
    eligibility.append(element('span', statusLabels[row.status] ?? row.status,
      'tag ' + (row.status === 'eligible' ? 'good' : row.status === 'opted_out' ? 'excluded' : '')));
    tr.append(identity, element('td', detail), element('td', row.canceledAt ? dateFormat.format(row.canceledAt * 1000) : '—'), eligibility);
    return tr;
  }));
}

async function loadAudience() {
  try {
    state.audience = await api('/api/audience');
    renderAudience();
    if (state.step === 1) renderSegments();
    updateActions();
  } catch (error) {
    byId('audience-status').textContent = state.audience ? 'Refresh failed. Showing the last loaded subscribers.' : 'Stripe subscribers could not be loaded.';
    throw error;
  }
}

function renderSegments() {
  const matching = matchingRows();
  byId('days').value = state.days;
  byId('days').disabled = approved();
  byId('segment-options').replaceChildren(...Object.entries(names).map(([persona, name]) => {
    const box = element('label', undefined, 'card');
    const select = document.createElement('input');
    select.type = 'checkbox';
    select.checked = state.segments.includes(persona);
    select.disabled = approved();
    select.addEventListener('change', () => {
      state.segments = select.checked ? [...state.segments, persona] : state.segments.filter(value => value !== persona);
      state.dirty = true;
      renderSegments();
      selectPersonaFocus(persona);
      updateActions();
    });
    select.value = persona;
    const count = matching.filter(row => row.persona === persona).length;
    box.append(select, name, element('p', `${count} eligible`, 'subtle'));
    return box;
  }));
  byId('segment-count').textContent = approved()
    ? `${state.campaign.recipients.length} subscribers in the approved audience.`
    : `${targetCount()} eligible subscribers selected. Opt-outs are excluded automatically.`;
}

function selectPersonaFocus(persona) {
  for (const input of byId('segment-options').querySelectorAll('input')) {
    if (input.value === persona) input.focus();
  }
}

function renderDiscounts() {
  byId('discount-options').replaceChildren(...state.segments.map(persona => {
    const card = element('article', undefined, 'card');
    const amount = document.createElement('input');
    amount.type = 'number';
    amount.name = persona;
    amount.min = '1';
    amount.max = '20';
    amount.step = '1';
    amount.placeholder = 'AI suggestion';
    amount.value = state.discounts[persona] ?? '';
    amount.disabled = approved();
    amount.addEventListener('input', () => {
      state.discounts[persona] = amount.value === '' ? null : Number(amount.value);
      state.dirty = true;
      updateActions();
    });
    const label = element('label', 'Discount (%)');
    label.append(amount);
    const locked = state.campaign?.offers?.[persona]?.discount ?? state.campaign?.discount;
    card.append(element('h3', names[persona]),
      approved() ? element('p', `${locked}% approved`) : label);
    return card;
  }));
}

function renderDraft() {
  const draft = byId('draft-summary');
  const campaign = state.campaign;
  draft.replaceChildren();
  if (!campaign) return;
  if (state.dirty) {
    draft.append(element('p', 'Your setup changed. Generate a fresh draft to review the updated campaign.', 'callout'));
    return;
  }
  const grid = element('div', undefined, 'card-grid');
  for (const persona of state.segments) {
    const offer = campaign.offers?.[persona];
    if (!offer && campaign.offers) continue;
    const card = element('article', undefined, 'card');
    const count = campaign.recipients.filter(row => row.persona === persona).length;
    card.append(element('h3', names[persona]),
      element('p', `${offer?.discount ?? campaign.discount}% off · ${count} recipients`, 'tag good'),
      element('p', offer?.message ?? campaign.message));
    grid.append(card);
  }
  draft.append(grid);
}

function renderBilling() {
  const config = state.billing;
  const ready = config?.mode === 'recovery';
  const fee = ready ? money(config.recoveryFee, config.currency) : null;
  const choices = [
    ['Pay per verified recovery', ready ? 'Selected' : 'Setup required',
      ready ? `${fee} for each subscriber who returns and completes their first payment. Stripe Billing adds these recoveries to Vogue’s invoice.` : 'Connect the test Stripe Billing subscription to activate outcome-based billing.', ready],
    ['Monthly subscription', 'Available model', 'A fixed monthly amount using a recurring Stripe Billing price.', false],
    ['Prepaid campaign credits', 'Available model', 'Credit bundles and usage drawdown using Stripe Billing credits.', false]
  ];
  const cards = choices.map(([label, status, description, selected]) => {
    const card = element('article', undefined, selected ? 'billing-choice selected' : 'billing-choice');
    const title = element('h3', label);
    title.append(element('span', status, selected ? 'tag good' : 'tag'));
    card.append(title, element('p', description));
    if (!selected && status === 'Available model') card.append(element('small', 'Not enabled for this demo.', 'subtle'));
    return card;
  });
  byId('billing-options').replaceChildren(cards[0]);
  byId('other-billing-options').replaceChildren(...cards.slice(1));
  const count = currentDraft() ? state.campaign.recipients.length : targetCount();
  byId('billing-estimate').textContent = ready
    ? `Estimated campaign charge: ${money(0, config.currency)}–${money(count * config.recoveryFee, config.currency)} for ${count} eligible subscribers. The final amount is based on paid recoveries.`
    : 'No merchant billing model is active for this workspace.';
  byId('billing-preview').hidden = !ready;
}

function renderLaunch() {
  const campaign = state.campaign;
  byId('launch-summary').hidden = !approved();
  byId('launch-description').textContent = approved()
    ? 'Preview subscriber emails and track paid conversions.'
    : 'Approve your draft to prepare each subscriber’s personalized email and offer link.';
  if (!approved()) return;
  const { conversions, links, conversionRate } = campaign.metrics;
  byId('results').textContent = `${conversions} paid · ${links} offer links issued · ${conversionRate}% conversion`;
  byId('offer-links').replaceChildren(...campaign.recipients.map(recipient => {
    const row = document.createElement('li');
    const detail = element('span', recipient.email + (recipient.convertedAt ? ' · Converted' : ''));
    if (recipient.currency && recipient.renewalAmount) {
      const first = recipient.renewalAmount - Math.round(recipient.renewalAmount * recipient.discount / 100);
      detail.append(element('small', `${money(first, recipient.currency)} first payment · then ${money(recipient.renewalAmount, recipient.currency)} per ${recipient.persona === 'annual' ? 'year' : 'month'}`, 'subtle'));
    }
    row.append(detail);
    const button = element('button', 'Preview email', 'secondary');
    button.setAttribute('aria-label', 'Preview email for ' + recipient.email);
    button.addEventListener('click', () => showEmailPreview(recipient));
    row.append(button);
    return row;
  }));
}

function showEmailPreview(recipient) {
  const dialog = byId('email-preview');
  const prepare = byId('prepare-email');
  const copy = byId('copy-email');
  const cta = byId('open-offer');
  const status = byId('email-status');
  const campaign = state.campaign;
  const offer = campaign.offers?.[recipient.persona] ?? campaign;
  byId('email-recipient').textContent = recipient.email;
  byId('email-subject').textContent = `Come back to Vogue and save ${offer.discount}%`;
  byId('email-message').textContent = offer.message;
  const period = recipient.persona === 'annual' ? 'year' : 'month';
  byId('email-terms').textContent = recipient.currency && recipient.renewalAmount
    ? `After the first payment, your subscription renews at ${money(recipient.renewalAmount, recipient.currency)} per ${period}.`
    : 'The discount applies to your first subscription payment.';
  cta.hidden = true;
  cta.removeAttribute('href');
  copy.hidden = true;
  prepare.hidden = Boolean(recipient.convertedAt);
  prepare.disabled = false;
  prepare.textContent = recipient.claimIssued ? 'Load offer link' : 'Create offer link';
  status.textContent = recipient.convertedAt ? 'This subscriber already converted.' : '';
  prepare.onclick = async () => {
    prepare.disabled = true;
    status.textContent = '';
    try {
      const { url } = await campaignApi('/claim-link', { customerId: recipient.customerId });
      cta.href = url;
      cta.hidden = false;
      copy.hidden = false;
      prepare.hidden = true;
      status.textContent = 'Offer link is ready. Select Claim my offer to see the subscriber experience.';
      state.campaign = await campaignApi();
      renderLaunch();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      prepare.disabled = false;
    }
  };
  copy.onclick = async () => {
    const email = [
      `To: ${recipient.email}`,
      `Subject: ${byId('email-subject').textContent}`,
      '', offer.message, '', `Claim my offer: ${cta.href}`, '', byId('email-terms').textContent
    ].join('\n');
    try {
      await navigator.clipboard.writeText(email);
      status.textContent = 'Email draft copied.';
    } catch {
      status.textContent = 'Clipboard access is unavailable. You can select and copy the preview.';
    }
  };
  dialog.showModal();
}

function updateActions() {
  byId('to-discounts').disabled = !approved() && !targetCount();
  byId('review-launch').disabled = !currentDraft();
  byId('generate-form').hidden = approved();
  byId('generate').disabled = !targetCount();
  byId('approve').hidden = approved();
  byId('approve').disabled = !currentDraft();
  const status = byId('campaign-status');
  status.hidden = !state.campaign;
  status.textContent = approved() ? 'Approved' : 'Draft';
}

function go(step) {
  state.step = step;
  document.querySelectorAll('[data-panel]').forEach(panel => { panel.hidden = Number(panel.dataset.panel) !== step; });
  document.querySelectorAll('[data-step]').forEach(button => {
    if (Number(button.dataset.step) === step) button.setAttribute('aria-current', 'step');
    else button.removeAttribute('aria-current');
  });
  if (step === 1) renderSegments();
  if (step === 2) renderDiscounts();
  if (step === 3) renderDraft();
  if (step === 4) renderLaunch();
  updateActions();
}

function loadSettings(campaign) {
  state.campaign = campaign;
  if (!campaign) return;
  state.segments = campaign.segment?.personas ?? [...new Set(campaign.recipients.map(row => row.persona).filter(Boolean))];
  if (!state.segments.length) state.segments = Object.keys(names);
  state.days = campaign.segment?.days ?? 30;
  state.discounts = Object.fromEntries(Object.entries(campaign.offers ?? {})
    .map(([persona, offer]) => [persona, offer.source === 'merchant' ? offer.discount : null]));
  byId('goal').value = campaign.goal;
}

document.querySelectorAll('[data-step], [data-next]').forEach(button => button.addEventListener('click', () =>
  go(Number(button.dataset.step ?? button.dataset.next))));
byId('search').addEventListener('input', renderAudience);
byId('refresh-audience').addEventListener('click', event => run(event.currentTarget, loadAudience));
byId('days').addEventListener('change', event => {
  state.days = Number(event.target.value);
  state.dirty = true;
  renderSegments();
  updateActions();
});
byId('goal').addEventListener('input', () => {
  state.dirty = true;
  renderDraft();
  updateActions();
});
byId('discount-form').addEventListener('submit', event => {
  event.preventDefault();
  go(3);
});
byId('generate-form').addEventListener('submit', event => {
  event.preventDefault();
  run(event.submitter, async () => {
    const discounts = Object.fromEntries(state.segments.map(persona => [persona, state.discounts[persona] ?? null]));
    loadSettings(await campaignApi('', {
      goal: byId('goal').value, discounts, segment: { personas: state.segments, days: state.days }
    }));
    state.dirty = false;
    renderDraft();
  });
});
byId('approve').addEventListener('click', event => run(event.currentTarget, async () => {
  state.campaign = await campaignApi('/approve', {});
  go(4);
}));
function renderInvoice() {
  if (!state.invoice) return;
  const { invoice, campaign } = state.invoice;
  byId('invoice-summary').textContent = invoice ? 'Stripe sandbox · upcoming billing period' : 'No test invoice is available.';
  const metrics = invoice ? [
    ['Upcoming total', money(invoice.amount, invoice.currency)],
    ['Recoveries this period', invoice.recoveries],
    ['From this campaign', campaign?.billedRecoveries ?? 0]
  ] : [];
  byId('invoice-metrics').replaceChildren(...metrics.map(([label, value]) => {
    const card = element('div', undefined, 'metric');
    card.append(element('strong', value), element('span', label));
    return card;
  }));
}

async function loadInvoice(reconcile = false) {
  byId('invoice-summary').textContent = 'Loading invoice preview…';
  try {
    const campaign = reconcile ? await campaignApi('/billing', {}) : state.campaign;
    const invoice = await campaignApi('/billing');
    state.invoice = { invoice, campaign };
    renderInvoice();
  } catch (error) {
    byId('invoice-summary').textContent = 'Could not load the Stripe invoice. Try refreshing the preview.';
    throw error;
  }
}

function switchWorkspace(workspace) {
  state.workspace = workspace;
  const billing = workspace === 'billing';
  byId('campaign-workspace').hidden = billing;
  byId('billing-workspace').hidden = !billing;
  document.querySelectorAll('[data-workspace-tab]').forEach(button => {
    if (button.dataset.workspaceTab === workspace) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  showNotice('');
  if (!billing) return;
  renderBilling();
  if (state.billing?.mode === 'recovery') {
    renderInvoice();
    if (!state.invoice) loadInvoice().catch(error => showNotice(error.message, true));
  }
}

document.querySelectorAll('[data-workspace-tab]').forEach(button => button.addEventListener('click', () =>
  switchWorkspace(button.dataset.workspaceTab)));
byId('refresh-invoice').addEventListener('click', event => run(event.currentTarget, () => loadInvoice(true)));

Promise.allSettled([loadAudience(), campaignApi().then(loadSettings), campaignApi('/billing-options').then(billing => {
  state.billing = billing;
})]).then(results => {
  const error = results.find(result => result.status === 'rejected');
  if (error) showNotice(error.reason.message, true);
  const completed = new URLSearchParams(location.search).get('checkout') === 'success';
  go(completed ? 4 : state.step);
  if (state.workspace === 'billing') switchWorkspace('billing');
});
setInterval(async () => {
  if (state.workspace !== 'campaign' || state.step !== 4 || !approved() || state.approvedRefresh) return;
  state.approvedRefresh = true;
  try {
    const campaign = await campaignApi();
    if (JSON.stringify(campaign.metrics) !== JSON.stringify(state.campaign.metrics)) {
      state.campaign = campaign;
      renderLaunch();
    }
  } catch {
    // Keep the latest displayed results if the polling request fails.
  } finally {
    state.approvedRefresh = false;
  }
}, 5000);
