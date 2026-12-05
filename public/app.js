const byId = id => document.getElementById(id);
const notice = byId('notice');

async function api(path = '', body) {
  const options = body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  };
  const response = await fetch('/api/campaign' + path, options);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

const personaLabels = { monthly: 'Former monthly subscribers', annual: 'Former annual subscribers' };

function renderOffers(campaign, approved) {
  const form = byId('offer-controls');
  const summary = byId('offer-summary');
  form.hidden = !campaign.offers || approved;
  summary.hidden = !campaign.offers || !approved;
  if (!campaign.offers) return;
  byId('save-offers').disabled = true;
  const cards = Object.entries(campaign.offers).map(([persona, offer]) => {
    const card = document.createElement('article');
    const count = campaign.recipients.filter(recipient => recipient.persona === persona).length;
    const title = document.createElement('h3');
    title.textContent = personaLabels[persona];
    const detail = document.createElement('p');
    detail.textContent = `${count} eligible · ${offer.discount}% off · ${offer.source === 'ai' ? 'AI suggestion' : 'Merchant override'}`;
    const copy = document.createElement('p');
    copy.textContent = offer.message;
    card.append(title, detail, copy);
    if (!approved) {
      const label = document.createElement('label');
      label.textContent = 'Discount (%)';
      const input = document.createElement('input');
      input.type = 'number';
      input.name = persona;
      input.min = '1';
      input.max = '20';
      input.step = '1';
      input.placeholder = `AI suggests ${offer.suggestedDiscount}%`;
      if (offer.source === 'merchant') input.value = offer.discount;
      label.append(input);
      card.append(label);
    }
    return card;
  });
  (approved ? summary : byId('personas')).replaceChildren(...cards);
}

function renewalLabel(recipient) {
  if (!recipient.currency || !Number.isInteger(recipient.renewalAmount)) return '';
  const formatter = new Intl.NumberFormat(undefined, { style: 'currency', currency: recipient.currency });
  const exponent = formatter.resolvedOptions().maximumFractionDigits;
  const amount = recipient.renewalAmount / 10 ** exponent;
  const first = (recipient.renewalAmount - Math.round(recipient.renewalAmount * recipient.discount / 100)) / 10 ** exponent;
  return ` · ${formatter.format(first)} first payment · then ${formatter.format(amount)} per ${recipient.persona === 'annual' ? 'year' : 'month'}`;
}

function render(campaign) {
  byId('campaign').hidden = !campaign;
  if (!campaign) return;
  const approved = campaign.status === 'approved';
  byId('draft').hidden = approved;
  byId('approve').disabled = false;
  renderOffers(campaign, approved);
  byId('message').hidden = Boolean(campaign.offers);
  byId('offer').textContent = campaign.offers ? (approved ? 'Campaign approved' : 'Review your campaign') : `${campaign.discount}% off · ${approved ? 'Approved' : 'Draft'}`;
  byId('message').textContent = campaign.message;
  byId('approve').hidden = approved;
  const { conversions, links, conversionRate, eligible } = campaign.metrics;
  byId('merchant-billing').hidden = !approved;
  if (approved && !byId('billing-summary').textContent) {
    byId('billing-summary').textContent = '$2 per verified recovery in the Stripe sandbox.';
  }
  if (conversions && new URLSearchParams(location.search).get('checkout') === 'success') {
    notice.textContent = 'Stripe confirmed payment.';
  }
  byId('metrics').textContent = `${conversions} paid / ${links} links shared (${conversionRate}%). ${eligible} eligible.`;
  const rows = campaign.recipients.map(recipient => {
    const row = document.createElement('li');
    const offer = recipient.persona ? ` · ${recipient.persona} · ${recipient.discount}% off${renewalLabel(recipient)}` : '';
    row.textContent = recipient.email + offer + (recipient.convertedAt ? ' · Converted' : '');
    if (approved && !recipient.convertedAt) {
      const button = document.createElement('button');
      button.textContent = recipient.claimIssued ? 'Copy offer link' : 'Create offer link';
      button.addEventListener('click', () => run(button, async () => {
        const { url } = await api('/claim-link', { customerId: recipient.customerId });
        const current = await api();
        render(current);
        try {
          await navigator.clipboard.writeText(url);
          notice.textContent = 'Offer link copied.';
        } catch {
          notice.textContent = url;
        }
      }));
      row.append(button);
    }
    return row;
  });
  byId('recipients').replaceChildren(...rows);
}

async function run(button, action) {
  notice.textContent = '';
  button.disabled = true;
  try {
    await action();
  } catch (error) {
    notice.textContent = error.message;
  } finally {
    if (button !== byId('save-offers')) button.disabled = false;
  }
}

byId('draft').addEventListener('submit', event => {
  event.preventDefault();
  run(event.submitter, async () => render(await api('', { goal: byId('goal').value })));
});
byId('offer-controls').addEventListener('input', () => {
  byId('save-offers').disabled = false;
  byId('approve').disabled = true;
});
byId('offer-controls').addEventListener('submit', event => {
  event.preventDefault();
  const discounts = Object.fromEntries([...new FormData(event.currentTarget)].map(([name, value]) =>
    [name, value === '' ? null : Number(value)]));
  run(event.submitter, async () => {
    try {
      render(await api('/offers', { discounts }));
    } catch (error) {
      byId('save-offers').disabled = false;
      throw error;
    }
  });
});
byId('approve').addEventListener('click', event =>
  run(event.currentTarget, async () => render(await api('/approve', {}))));
byId('sync-billing').addEventListener('click', event => run(event.currentTarget, async () => {
  const campaign = await api('/billing', {});
  const preview = await api('/billing');
  if (!preview) return;
  const amount = new Intl.NumberFormat(undefined, { style: 'currency', currency: preview.currency }).format(preview.amount / 100);
  byId('billing-summary').textContent = `Stripe upcoming invoice: ${amount}. ${campaign.billedRecoveries} recoveries reported by this campaign. Stripe may take a moment to aggregate new usage.`;
}));
api().then(render).catch(error => { notice.textContent = error.message; });
if (new URLSearchParams(location.search).get('checkout') === 'success') {
  notice.textContent = 'Checkout completed. The dashboard updates once Stripe confirms payment.';
}
setInterval(() => { if (byId('draft').hidden) api().then(render).catch(() => {}); }, 5000);
