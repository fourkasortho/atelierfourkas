// Cloudflare Pages Function: one delivery path for the practice's website forms.
//
//   POST /api/contact   JSON from the Atelier request form (site:"atelier")
//                       or from the ICTINUS enquiry form on ictinusortho.com (site:"ictinus").
//                       Sends one email to the practice through Cloudflare Email Sending
//                       (same token and sender domain as /api/executive).
//   GET  /api/contact   {"configured":true|false}, so the setup can be checked without sending.
//
// Recipients: fourkas@outlook.com plus the comma-separated Pages variable CONTACT_EMAILS
// (falls back to APPROVER_EMAILS). Set it in Cloudflare: Pages > atelierfourkas > Settings >
// Variables and secrets, then redeploy.
//
// The browser falls back to the old Web3Forms / FormSubmit path, then to the phone number,
// if this endpoint fails, so a broken setup never loses the visitor silently.

const ACCOUNT_ID = '353bc0840f8f901e8c693d6e453d29db';
const OWNER = 'fourkas@outlook.com';
const FROM = { address: 'executive@atelierfourkas.com', name: 'Ιστοσελίδα · Φόρμα επικοινωνίας' };
const ORIGINS = ['https://atelierfourkas.com', 'https://www.atelierfourkas.com', 'https://ictinusortho.com', 'https://www.ictinusortho.com',
  'https://drfourkas.com', 'https://www.drfourkas.com'];

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clean = (v, max = 120) => String(v ?? '').replace(max > 200 ? /[\r\t]+/g : /[\r\n\t]+/g, ' ').trim().slice(0, max);
const isEmail = (v) => /^[^\s@<>",;]+@[^\s@<>",;]+\.[a-z]{2,}$/i.test(v);

const recipients = (env) => [...new Set([OWNER, ...String(env.CONTACT_EMAILS || env.APPROVER_EMAILS || '')
  .split(',').map((x) => x.trim()).filter(isEmail)])];

function cors(request) {
  const o = request.headers.get('origin');
  const h = { 'content-type': 'application/json', 'cache-control': 'no-store', vary: 'origin' };
  if (o && (ORIGINS.includes(o) || /^https:\/\/[a-z0-9-]+\.(atelierfourkas|ictinus|drfourkas)\.pages\.dev$/.test(o))) {
    h['access-control-allow-origin'] = o;
    h['access-control-allow-methods'] = 'GET, POST, OPTIONS';
    h['access-control-allow-headers'] = 'content-type';
  }
  return h;
}

// Which fields each form sends, with the Greek label used in the email.
const FORMS = {
  atelier: {
    subject: (d) => `${d.card ? 'Κάρτα πρόσκλησης ' + d.card : 'Αίτημα γνωριμίας'} · Atelier · ${d.name}`,
    title: 'ATELIER · ΝΕΟ ΑΙΤΗΜΑ ΓΝΩΡΙΜΙΑΣ',
    fields: [['card', 'Κάρτα πρόσκλησης', 8], ['name', 'Ονοματεπώνυμο'], ['phone', 'Τηλέφωνο', 40], ['email', 'Email', 200],
      ['for', 'Η γνωριμία αφορά'], ['msg', 'Μήνυμα', 3000], ['lang', 'Γλώσσα σελίδας', 4]],
    valid: (d) => d.name && d.phone,
  },
  drfourkas: {
    subject: (d) => `Ραντεβού · ${d.practice || 'Ιατρείο'} · ${d.name}`,
    title: 'DRFOURKAS.COM · ΑΙΤΗΜΑ ΕΠΙΚΟΙΝΩΝΙΑΣ',
    fields: [['practice', 'Ιατρείο', 20], ['name', 'Ονοματεπώνυμο'], ['phone', 'Τηλέφωνο', 40], ['email', 'Email', 200],
      ['for', 'Αφορά'], ['msg', 'Μήνυμα', 3000], ['lang', 'Γλώσσα σελίδας', 4]],
    valid: (d) => d.name && d.phone,
  },
  ictinus: {
    subject: (d) => `ICTINUS enquiry · ${d.name}${d.practice ? ' · ' + d.practice : ''}`,
    title: 'ICTINUS · NEW ENQUIRY',
    fields: [['name', 'Name'], ['practice', 'Practice'], ['city', 'City / country'], ['email', 'Email', 200],
      ['phone', 'Phone', 40], ['interest', 'Interest'], ['message', 'Message', 3000]],
    valid: (d) => d.name && isEmail(d.email),
  },
};

async function sendMail(env, msg) {
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID || ACCOUNT_ID}/email/sending/send`, {
    method: 'POST',
    headers: { authorization: `Bearer ${env.CF_EMAIL_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ from: FROM, ...msg }),
  });
  if (!res.ok) console.log('contact send failed', res.status, (await res.text()).slice(0, 500));
  return res.ok;
}

async function submit(request, env, headers) {
  const out = (body, status = 200) => new Response(JSON.stringify(body), { status, headers });
  let raw;
  try { raw = await request.json(); } catch { return out({ ok: false, error: 'body' }, 400); }
  if (raw.botcheck) return out({ ok: true });
  const form = FORMS[raw.site];
  if (!form) return out({ ok: false, error: 'site' }, 400);
  const d = {};
  for (const [k, , max] of form.fields) d[k] = clean(raw[k], max || 120);
  if (!form.valid(d)) return out({ ok: false, error: 'fields' }, 400);
  if (!env.CF_EMAIL_TOKEN) return out({ ok: false, error: 'not-configured' }, 503);

  const rows = form.fields.filter(([k]) => d[k]).map(([k, label]) => [label, d[k]]);
  const tel = d.phone ? d.phone.replace(/[^\d+]/g, '') : '';
  const ok = await sendMail(env, {
    to: recipients(env),
    ...(isEmail(d.email) ? { reply_to: d.email } : {}),
    subject: form.subject(d),
    text: `${form.title}\n\n${rows.map(([k, v]) => `${k}: ${v}`).join('\n')}\n\nΑπό: ${request.headers.get('origin') || 'website'}`,
    html: `<div style="font:15px/1.6 Helvetica,Arial,sans-serif;color:#1a1a1a;max-width:560px"><p style="font-size:12px;letter-spacing:.2em;color:#8a6d1f">${form.title}</p><table style="border-collapse:collapse;margin:12px 0 20px">${rows.map(([k, v]) => `<tr><td style="padding:5px 18px 5px 0;color:#777;vertical-align:top">${esc(k)}</td><td style="padding:5px 0;white-space:pre-wrap"><b>${esc(v)}</b></td></tr>`).join('')}</table>${tel ? `<p><a href="tel:${esc(tel)}" style="display:inline-block;background:#E9B422;color:#0E0D0C;text-decoration:none;padding:12px 22px;letter-spacing:.14em;font-size:13px">ΚΛΗΣΗ ${esc(d.phone)}</a></p>` : ''}<p style="color:#999;font-size:12px">Από: ${esc(request.headers.get('origin') || 'website')}</p></div>`,
  });
  console.log('contact', raw.site, ok ? 'sent' : 'failed');
  return ok ? out({ ok: true }) : out({ ok: false, error: 'send' }, 502);
}

export async function onRequest({ request, env }) {
  const headers = cors(request);
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (request.method === 'GET') return new Response(JSON.stringify({ configured: !!env.CF_EMAIL_TOKEN, recipients: recipients(env).length }), { headers });
  if (request.method === 'POST') return submit(request, env, headers);
  return new Response('Method not allowed', { status: 405, headers });
}
