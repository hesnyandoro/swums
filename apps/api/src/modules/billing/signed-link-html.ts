/**
 * Server-rendered signed-link HTML pages (B2.08 / §9.1).
 * System fonts only; bilingual EN/SW; no JS; never leak stack traces or invoice
 * data on error/expired pages.
 */

export type SignedLinkPageData = {
  accountNumber: string
  customerName: string
  invoiceNumber: string
  billingPeriod: string
  totalAmountKes: string
  dueDate: string
  balance: string
  paybill: string
  pdfHref: string
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function formatKes(amount: string): string {
  const whole = amount.includes('.') ? amount.split('.')[0]! : amount
  const n = Number(whole)
  if (!Number.isFinite(n)) return `KSh ${escapeHtml(whole)}`
  return `KSh ${n.toLocaleString('en-KE')}`
}

const shell = (title: string, body: string) => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <style>
    :root { color-scheme: light; }
    body {
      margin: 0;
      font-family: system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      line-height: 1.45;
      color: #14212b;
      background: linear-gradient(180deg, #eef4f7 0%, #f7fafb 40%, #ffffff 100%);
      min-height: 100vh;
    }
    main {
      max-width: 36rem;
      margin: 0 auto;
      padding: 1.5rem 1.25rem 3rem;
    }
    h1 { font-size: 1.5rem; margin: 0 0 0.35rem; letter-spacing: -0.02em; }
    .lede { color: #4a5a66; margin: 0 0 1.25rem; font-size: 0.95rem; }
    .row { display: flex; justify-content: space-between; gap: 1rem; padding: 0.45rem 0; border-bottom: 1px solid #d7e0e6; }
    .label { color: #4a5a66; font-size: 0.85rem; }
    .value { font-weight: 600; text-align: right; }
    .pay {
      margin-top: 1.25rem;
      padding: 1rem;
      background: #f0f6f8;
      border: 1px solid #c9d8e0;
    }
    .pay h2 { margin: 0 0 0.5rem; font-size: 1.05rem; }
    a.btn {
      display: inline-block;
      margin-top: 1.25rem;
      padding: 0.75rem 1.1rem;
      background: #0b6e4f;
      color: #fff;
      text-decoration: none;
      font-weight: 600;
      border-radius: 0.35rem;
    }
    .muted { color: #5b6b76; font-size: 0.9rem; margin-top: 1.5rem; }
  </style>
</head>
<body>
  <main>
    ${body}
  </main>
</body>
</html>`

export function renderSignedLinkBillPage(data: SignedLinkPageData): string {
  const body = `
    <h1>Syokimau Estate</h1>
    <p class="lede">Water bill / Bili ya maji · no sign-in needed</p>
    <div class="row"><span class="label">Account / Akaunti</span><span class="value">${escapeHtml(data.accountNumber)}</span></div>
    <div class="row"><span class="label">Customer / Mteja</span><span class="value">${escapeHtml(data.customerName)}</span></div>
    <div class="row"><span class="label">Invoice / Bili</span><span class="value">${escapeHtml(data.invoiceNumber)}</span></div>
    <div class="row"><span class="label">Period / Kipindi</span><span class="value">${escapeHtml(data.billingPeriod)}</span></div>
    <div class="row"><span class="label">Amount due / Jumla</span><span class="value">${formatKes(data.totalAmountKes)}</span></div>
    <div class="row"><span class="label">Balance / Salio</span><span class="value">${formatKes(data.balance)}</span></div>
    <div class="row"><span class="label">Due date / Tarehe</span><span class="value">${escapeHtml(data.dueDate)}</span></div>
    <section class="pay" aria-label="Payment instructions">
      <h2>Pay with M-Pesa / Lipa na M-Pesa</h2>
      <div class="row"><span class="label">Paybill</span><span class="value">${escapeHtml(data.paybill)}</span></div>
      <div class="row"><span class="label">Account / Akaunti</span><span class="value">${escapeHtml(data.accountNumber)}</span></div>
      <div class="row"><span class="label">Amount / Kiasi</span><span class="value">${formatKes(data.totalAmountKes)}</span></div>
    </section>
    <a class="btn" href="${escapeHtml(data.pdfHref)}">Download PDF / Pakua PDF</a>
    <p class="muted">This link expires in 30 days. Ask the estate office for a fresh link if it stops working.</p>
  `
  return shell('Syokimau Estate bill', body)
}

export function renderSignedLinkExpiredPage(): string {
  const body = `
    <h1>This bill link has expired</h1>
    <p class="lede">Kiungo hiki cha bili kimeisha muda wake.</p>
    <p>Open your bill in the customer portal, or ask the estate office for a new signed link. / Fungua bili yako kwenye portal, au omba ofisi kiungo kipya.</p>
    <p class="muted">No invoice details are shown on this page.</p>
  `
  return shell('Link expired', body)
}

export function renderSignedLinkInvalidPage(): string {
  const body = `
    <h1>Bill link not valid</h1>
    <p class="lede">Kiungo hiki si sahihi.</p>
    <p>Check the link from your SMS, or contact the estate office for a new one. / Angalia SMS yako, au wasiliana na ofisi.</p>
  `
  return shell('Invalid link', body)
}
