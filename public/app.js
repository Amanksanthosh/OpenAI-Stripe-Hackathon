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

function render(campaign) {
  byId('campaign').hidden = !campaign;
  if (!campaign) return;
  const approved = campaign.status === 'approved';
  byId('draft').hidden = approved;
  byId('offer').textContent = `${campaign.discount}% off · ${approved ? 'Approved' : 'Draft'}`;
  byId('message').textContent = campaign.message;
  byId('approve').hidden = approved;
  const { conversions, links, conversionRate, eligible } = campaign.metrics;
  byId('metrics').textContent = `${conversions} paid / ${links} Checkout links (${conversionRate}%). ${eligible} eligible.`;
  const rows = campaign.recipients.map(recipient => {
    const row = document.createElement('li');
    row.textContent = recipient.email + (recipient.convertedAt ? ' · Converted' : '');
    if (approved && !recipient.convertedAt) {
      const button = document.createElement('button');
      button.textContent = recipient.checkoutUrl ? 'Copy Checkout link' : 'Create Checkout link';
      button.addEventListener('click', () => run(button, async () => {
        const { url } = await api('/checkout', { customerId: recipient.customerId });
        const current = await api();
        render(current);
        try {
          await navigator.clipboard.writeText(url);
          notice.textContent = 'Checkout link copied.';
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
    button.disabled = false;
  }
}

byId('draft').addEventListener('submit', event => {
  event.preventDefault();
  run(event.submitter, async () => render(await api('', { goal: byId('goal').value })));
});
byId('approve').addEventListener('click', event =>
  run(event.currentTarget, async () => render(await api('/approve', {}))));
api().then(render).catch(error => { notice.textContent = error.message; });
if (new URLSearchParams(location.search).get('checkout') === 'success') {
  notice.textContent = 'Checkout completed. The dashboard updates once Stripe confirms payment.';
}
setInterval(() => { if (byId('draft').hidden) api().then(render).catch(() => {}); }, 5000);
