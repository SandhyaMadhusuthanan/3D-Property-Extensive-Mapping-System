
require('dotenv').config();

const express = require('express');
const path = require('path');
const crypto = require('crypto');
const rateLimit = require('express-rate-limit');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

app.use(express.json({ limit: '10kb' }));

// Keep serving your existing prototype folder.
app.use(express.static(path.join(__dirname, '01. prototype')));

const otpStore = new Map();

const OTP_TTL_MS = 5 * 60 * 1000;
const RESEND_COOLDOWN_MS = 30 * 1000;
const MAX_VERIFY_ATTEMPTS = 5;

const sendLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 2,
  standardHeaders: 'draft-7',
  legacyHeaders: false
});

const verifyLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false
});

function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase();
}

function validEmail(email) {
  return email.length <= 254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
}

function hashOtp(otp) {
  return crypto.createHash('sha256').update(otp).digest();
}

async function sendBrevoEmail(email, otp) {
  const response = await fetch(
    'https://api.brevo.com/v3/smtp/email',
    {
      method: 'POST',
      headers: {
        'accept': 'application/json',
        'api-key': process.env.BREVO_API_KEY,
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        sender: {
          name: process.env.BREVO_SENDER_NAME,
          email: process.env.BREVO_SENDER_EMAIL
        },
        to: [{ email }],
        subject: 'Your ULPIN verification code',
        textContent:
          `Your ULPIN verification code is ${otp}. ` +
          'It expires in 5 minutes. Do not share this code.',
        htmlContent: `
          <div style="font-family:Arial,sans-serif;max-width:480px;margin:auto;padding:24px;color:#26304a">
            <h2>ULPIN Email Verification</h2>
            <p>Use this one-time password to continue signing in.</p>
            <div style="font-size:32px;font-weight:bold;letter-spacing:8px;
              padding:18px;background:#f1f3f9;text-align:center;border-radius:8px">
              ${otp}
            </div>
            <p>This code expires in <b>5 minutes</b>.</p>
            <p>Please do not share it with anyone.</p>
            <small>If you did not request this code, you can ignore this email.</small>
          </div>
        `
      })
    }
  );

  if (!response.ok) {
    const details = await response.text();
    console.error('Brevo delivery error:', response.status, details);
    throw new Error('Brevo could not send the email.');
  }

  return response.json();
}

// Send a real email OTP.
app.post('/api/otp/send', sendLimiter, async (req, res) => {
  const email = normalizeEmail(req.body?.email);

  if (!validEmail(email)) {
    return res.status(400).json({
      success: false,
      message: 'Enter a valid email address.'
    });
  }

  if (
    !process.env.BREVO_API_KEY ||
    !process.env.BREVO_SENDER_EMAIL ||
    !process.env.BREVO_SENDER_NAME
  ) {
    return res.status(503).json({
      success: false,
      message: 'Email service is not configured.'
    });
  }

  const previous = otpStore.get(email);

  if (
    previous &&
    Date.now() - previous.createdAt < RESEND_COOLDOWN_MS
  ) {
    return res.status(429).json({
      success: false,
      message: 'Please wait 30 seconds before requesting another OTP.'
    });
  }

  const otp = String(crypto.randomInt(100000, 1000000));
  const now = Date.now();

  otpStore.set(email, {
    hash: hashOtp(otp),
    createdAt: now,
    expiresAt: now + OTP_TTL_MS,
    attempts: 0
  });

  try {
    await sendBrevoEmail(email, otp);

    return res.json({
      success: true,
      message: 'OTP sent. Check your inbox and spam folder.'
    });
  } catch (error) {
    otpStore.delete(email);
    console.error('OTP email failed:', error.message);

    return res.status(502).json({
      success: false,
      message: 'Unable to send OTP. Please try again later.'
    });
  }
});

// Verify the OTP on the server, not in browser JavaScript.
app.post('/api/otp/verify', verifyLimiter, (req, res) => {
  const email = normalizeEmail(req.body?.email);
  const otp = String(req.body?.otp || '');

  if (!validEmail(email) || !/^\d{6}$/.test(otp)) {
    return res.status(400).json({
      success: false,
      message: 'Enter a valid email and six-digit OTP.'
    });
  }

  const record = otpStore.get(email);

  if (!record) {
    return res.status(400).json({
      success: false,
      message: 'No active OTP found. Request a new code.'
    });
  }

  if (Date.now() > record.expiresAt) {
    otpStore.delete(email);
    return res.status(400).json({
      success: false,
      message: 'OTP expired. Request a new code.'
    });
  }

  record.attempts += 1;

  if (record.attempts > MAX_VERIFY_ATTEMPTS) {
    otpStore.delete(email);
    return res.status(429).json({
      success: false,
      message: 'Too many incorrect attempts. Request a new OTP.'
    });
  }

  const suppliedHash = hashOtp(otp);

  if (!crypto.timingSafeEqual(suppliedHash, record.hash)) {
    return res.status(400).json({
      success: false,
      message: 'Incorrect OTP. Please try again.'
    });
  }

  otpStore.delete(email);

  return res.json({
    success: true,
    message: 'Email verified successfully.'
  });
});

// Simple backend health check.
app.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    emailConfigured: Boolean(
      process.env.BREVO_API_KEY &&
      process.env.BREVO_SENDER_EMAIL &&
      process.env.BREVO_SENDER_NAME
    )
  });
});

const PORT = Number(process.env.PORT || 3000);

app.listen(PORT, '0.0.0.0', () => {
  console.log(`ULPIN server listening on port ${PORT}`);
});
