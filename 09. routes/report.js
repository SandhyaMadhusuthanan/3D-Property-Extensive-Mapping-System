// POST /api/report/send {email}
// POST /api/report/download {email, otp, format, report}  ->  password-locked file
const express = require('express');
const rateLimit = require('express-rate-limit');
const crypto = require('crypto');
const PDFDocument = require('pdfkit');
const officeCrypto = require('officecrypto-tool');

const router = express.Router();
router.use(express.json({ limit: '1mb' }));

const codes = new Map();
const limit = max => rateLimit({ windowMs: 10 * 60 * 1000, limit: max,
  message: { error: 'Too many requests. Try again in 10 minutes.' } });
const clean = v => String(v || '').trim().toLowerCase();
const text = v => String(v ?? '').slice(0, 500);

async function mail(to, subject, textContent) {
  const r = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': process.env.BREVO_API_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({
      sender: { name: process.env.BREVO_SENDER_NAME, email: process.env.BREVO_SENDER_EMAIL },
      to: [{ email: to }], subject, textContent
    })
  });
  if (!r.ok) throw new Error('Brevo error ' + r.status);
}

function makePdf(rep, password) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 40, pdfVersion: '1.7ext3',
      userPassword: password, ownerPassword: crypto.randomUUID(),
      permissions: { printing: 'highResolution', contentAccessibility: true } });
    const parts = [];
    doc.on('data', d => parts.push(d));
    doc.on('end', () => resolve(Buffer.concat(parts)));
    doc.on('error', reject);
    doc.font('Helvetica-Bold').fontSize(16).text(rep.title).moveDown();
    doc.fontSize(10);
    rep.summary.forEach(([k, v]) => doc.font('Helvetica-Bold').text(k + ': ', { continued: true })
      .font('Helvetica').text(v));
    doc.moveDown().font('Helvetica-Bold').fontSize(12).text('Property Register').moveDown(0.5);
    doc.fontSize(9);
    rep.rows.forEach(([ulpin, ...rest]) => {
      doc.font('Helvetica-Bold').text(ulpin);
      doc.font('Helvetica').text(rest.filter(Boolean).join(' | ')).moveDown(0.6);
    });
    doc.end();
  });
}

router.post('/send', limit(5), async (req, res) => {
  const email = clean(req.body?.email);
  if (!/^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(email)) return res.status(400).json({ error: 'Invalid email' });
  const otp = String(crypto.randomInt(100000, 1000000));
  try {
    await mail(email, 'ULPIN report download code', `Your download code is ${otp}. It expires in 5 minutes.`);
    codes.set(email, { otp, until: Date.now() + 300000, tries: 0 });
    res.json({ ok: true });
  } catch (err) {
    console.error(err.message);
    res.status(502).json({ error: 'Could not send the email' });
  }
});

router.post('/download', limit(15), async (req, res) => {
  const email = clean(req.body?.email);
  const { otp, format, report } = req.body || {};
  if (!['pdf', 'word'].includes(format) || !Array.isArray(report?.rows) || !Array.isArray(report?.summary) ||
      report.rows.length > 2000 || !report.rows.every(Array.isArray) || !report.summary.every(Array.isArray))
    return res.status(400).json({ error: 'Invalid report' });
  const own = req.body.password;
  if (own !== undefined && !/^[\x20-\x7e]{8,64}$/.test(String(own)))
    return res.status(400).json({ error: 'Password must be 8 to 64 characters' });
  const item = codes.get(email);
  if (!item || Date.now() > item.until || ++item.tries > 5)
    return res.status(400).json({ error: 'Code expired. Click Download again.' });
  if (String(otp).trim() !== item.otp) return res.status(400).json({ error: 'Wrong code', retry: true });
  codes.delete(email); // one use only

    const password = own !== undefined ? String(own) : crypto.randomBytes(6).toString('hex');
  const rep = {
    title: text(report.title),
    summary: report.summary.map(r => r.map(text)),
    rows: report.rows.map(r => r.map(text))
  };
  try {
    let file;
    if (format === 'pdf') file = await makePdf(rep, password);
    else {
      // docx is built in the browser; the server locks it
      file = await officeCrypto.encrypt(Buffer.from(String(report.docx || ''), 'base64'), { password });
    }
    if (own === undefined) await mail(email, 'Password for your ULPIN report',
      `Password to open your ${format === 'pdf' ? 'PDF' : 'Word'} report: ${password}`);
    res.set('Cache-Control', 'no-store').type('application/octet-stream').send(file);
  } catch (err) {
    console.error(err.message);
    res.status(500).json({ error: 'Could not create the report' });
  }
});

module.exports = router;
