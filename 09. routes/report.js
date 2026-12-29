// POST /api/report/send {email}  then  POST /api/report/verify {email, otp}
const router = require('express').Router();
const rateLimit = require('express-rate-limit');
const crypto = require('crypto');

const codes = new Map();
const limit = max => rateLimit({ windowMs: 10 * 60 * 1000, limit: max });
const clean = v => String(v || '').trim().toLowerCase();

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

router.post('/send', limit(3), async (req, res) => {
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

router.post('/verify', limit(10), async (req, res) => {
  const email = clean(req.body?.email);
  const item = codes.get(email);
  if (!item || Date.now() > item.until || ++item.tries > 5)
    return res.status(400).json({ error: 'Code expired. Start again.' });
  if (String(req.body?.otp).trim() !== item.otp) return res.status(400).json({ error: 'Wrong code' });
  codes.delete(email);
  const password = crypto.randomBytes(6).toString('hex');
  try {
    await mail(email, 'Password for your ULPIN report', `Password to open your PDF: ${password}`);
    res.json({ password });
  } catch (err) {
    console.error(err.message);
    res.status(502).json({ error: 'Could not send the password' });
  }
});

module.exports = router;
