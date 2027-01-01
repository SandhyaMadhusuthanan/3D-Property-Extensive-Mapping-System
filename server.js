require('dotenv').config();

const express = require('express');
const path = require('path');
const crypto = require('crypto');
const fs = require('fs/promises');
const rateLimit = require('express-rate-limit');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

// report route has its own, larger body limit, so it must come first
app.use('/api/report', require('./09. routes/report'));
app.use(express.json({ limit: '10kb' }));
app.use('/api/land', require('./09. routes/land'));
app.use('/api/property-finder', require('./09. routes/property-finder'));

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
            <p>Please do not share this code with anyone.</p>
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

/* ------------------------------------------------------------------
   LIVE OPENSTREETMAP DATA
   Returns mapped buildings, shops/businesses and land-use features
   within a maximum 10 km radius. OSM does not contain authoritative
   private ownership, title, Aadhaar, patta or ULPIN records.
------------------------------------------------------------------- */

const nearbyCache = new Map();
const NEARBY_RADIUS_MAX_KM = 10;
const NEARBY_CACHE_TTL_MS = 3 * 60 * 1000;
const NEARBY_RESULT_LIMIT = 3000;

const nearbyLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 12,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Too many nearby-data requests. Please wait a moment and try again.'
  }
});

function validCoordinate(value, min, max) {
  const n = Number(value);
  return Number.isFinite(n) && n >= min && n <= max;
}

function distanceKm(aLat, aLng, bLat, bLng) {
  const rad = Math.PI / 180;
  const dLat = (bLat - aLat) * rad;
  const dLng = (bLng - aLng) * rad;
  const h = Math.sin(dLat / 2) ** 2 +
    Math.cos(aLat * rad) * Math.cos(bLat * rad) *
    Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function classifyOsm(tags = {}) {
  if (tags.shop) return 'shop';

  if (tags.landuse) return 'land';

  const building = String(tags.building || '').toLowerCase();
  if (building === 'house' || building === 'detached' ||
      building === 'semidetached_house' || building === 'terrace' ||
      building === 'bungalow' || building === 'residential') {
    return 'house';
  }
  if (building === 'apartments' || building === 'residential') {
    return 'apartments';
  }
  if (building) return 'building';

  return 'building';
}

function categoryLabel(category) {
  return ({
    shop: 'Shop / business',
    land: 'Land-use area',
    house: 'House',
    apartments: 'Apartment building',
    building: 'Building'
  })[category] || 'Mapped place';
}

function buildOverpassQuery(lat, lng, radiusMeters) {
  return `
[out:json][timeout:40];
(
  node(around:${radiusMeters},${lat},${lng})["building"];
  way(around:${radiusMeters},${lat},${lng})["building"];
  relation(around:${radiusMeters},${lat},${lng})["building"];

  node(around:${radiusMeters},${lat},${lng})["shop"];
  way(around:${radiusMeters},${lat},${lng})["shop"];
  relation(around:${radiusMeters},${lat},${lng})["shop"];

  way(around:${radiusMeters},${lat},${lng})["landuse"~"^(residential|commercial|retail|industrial|allotments|farmland|construction)$"];
  relation(around:${radiusMeters},${lat},${lng})["landuse"~"^(residential|commercial|retail|industrial|allotments|farmland|construction)$"];
);
out geom center tags;
`;
}

async function requestOverpass(query) {
  // The former kumi endpoint has been renamed. Try current global instances
  // sequentially; never fan out parallel requests to public community servers.
  const endpoints = [
    'https://overpass.private.coffee/api/interpreter',
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
    'https://overpass-api.de/api/interpreter'
  ];
  const failures = [];

  for (const endpoint of endpoints) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 45000);

    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'accept': 'application/json',
          'user-agent': 'ULPIN-Property-Mapping/1.1 (+https://threed-property-extensive-mapping-system-wr4u.onrender.com)'
        },
        body: 'data=' + encodeURIComponent(query),
        signal: controller.signal
      });

      const responseText = await response.text();
      const contentType = response.headers.get('content-type') || '';

      if (!response.ok) {
        failures.push(`${new URL(endpoint).host}: HTTP ${response.status} ${responseText.slice(0, 180).replace(/\s+/g, ' ')}`);
        continue;
      }

      let data;
      try {
        data = JSON.parse(responseText);
      } catch (_parseError) {
        failures.push(`${new URL(endpoint).host}: expected JSON but received ${contentType || 'unknown content type'}; ${responseText.slice(0, 180).replace(/\s+/g, ' ')}`);
        continue;
      }

      if (!data || !Array.isArray(data.elements)) {
        failures.push(`${new URL(endpoint).host}: JSON response did not contain an elements array`);
        continue;
      }

      return data;
    } catch (error) {
      failures.push(`${new URL(endpoint).host}: ${error.name === 'AbortError' ? 'request timed out' : error.message}`);
    } finally {
      clearTimeout(timeout);
    }
  }

  const summary = failures.join(' | ').slice(0, 900);
  throw new Error(`All Overpass endpoints failed. ${summary}`);
}

function normalizeOsmElement(element, originLat, originLng) {
  const tags = element.tags || {};
  const point = element.type === 'node'
    ? { lat: element.lat, lng: element.lon }
    : element.center
      ? { lat: element.center.lat, lng: element.center.lon }
      : null;

  if (!point || !Number.isFinite(point.lat) || !Number.isFinite(point.lng)) {
    return null;
  }

  const category = classifyOsm(tags);
  const addressParts = [
    tags['addr:housenumber'],
    tags['addr:street'],
    tags['addr:suburb'],
    tags['addr:city'] || tags['addr:town'] || tags['addr:village']
  ].filter(Boolean);

  const levels = tags['building:levels'] || tags.levels || null;
  const height = tags.height || tags['building:height'] || null;

  return {
    id: `${element.type}/${element.id}`,
    osmType: element.type,
    osmId: element.id,
    name: tags.name || tags.brand || tags.operator || '',
    label: tags.name || categoryLabel(category),
    category,
    categoryLabel: categoryLabel(category),
    buildingType: tags.building || tags.shop || tags.landuse || '',
    shopType: tags.shop || '',
    landuse: tags.landuse || '',
    levels: levels ? String(levels) : '',
    height: height ? String(height) : '',
    address: addressParts.join(', '),
    lat: point.lat,
    lng: point.lng,
    distanceKm: Number(distanceKm(originLat, originLng, point.lat, point.lng).toFixed(2)),
    source: 'OpenStreetMap',
    sourceUrl: `https://www.openstreetmap.org/${element.type}/${element.id}`,
    footprint: Array.isArray(element.geometry)
      ? element.geometry.map(point => [Number(point.lon), Number(point.lat)]).filter(point => point.every(Number.isFinite))
      : null,
    tags
  };
}

app.get('/api/nearby', nearbyLimiter, async (req, res) => {
  const lat = Number(req.query.lat);
  const lng = Number(req.query.lng);
  const requestedRadius = Number(req.query.radiusKm || NEARBY_RADIUS_MAX_KM);

  if (!validCoordinate(lat, -90, 90) ||
      !validCoordinate(lng, -180, 180) ||
      !Number.isFinite(requestedRadius) ||
      requestedRadius <= 0 ||
      requestedRadius > NEARBY_RADIUS_MAX_KM) {
    return res.status(400).json({
      success: false,
      message: 'Valid latitude, longitude and a radius up to 10 km are required.'
    });
  }

  const radiusKm = Math.min(requestedRadius, NEARBY_RADIUS_MAX_KM);
  const cacheKey = `${lat.toFixed(3)}:${lng.toFixed(3)}:${radiusKm}`;
  const cached = nearbyCache.get(cacheKey);

  if (cached && Date.now() - cached.createdAt < NEARBY_CACHE_TTL_MS) {
    return res.json({ ...cached.payload, cached: true });
  }

  try {
    const query = buildOverpassQuery(lat, lng, Math.round(radiusKm * 1000));
    const osm = await requestOverpass(query);
    const seen = new Set();
    const features = [];

    for (const element of (osm.elements || [])) {
      const id = `${element.type}/${element.id}`;
      if (seen.has(id)) continue;
      seen.add(id);

      const feature = normalizeOsmElement(element, lat, lng);
      // Keep returned representative points within the requested radius.
      if (feature && feature.distanceKm <= radiusKm) features.push(feature);
      if (features.length >= NEARBY_RESULT_LIMIT) break;
    }

    features.sort((a, b) => a.distanceKm - b.distanceKm);

    const payload = {
      success: true,
      center: { lat, lng },
      radiusKm,
      count: features.length,
      truncated: features.length >= NEARBY_RESULT_LIMIT,
      source: 'OpenStreetMap via Overpass API',
      attribution: '© OpenStreetMap contributors',
      ownershipDataAvailable: false,
      notice: 'Mapped features are not proof of ownership. Private ownership, title, survey and ULPIN details require authorized official records.',
      features
    };

    nearbyCache.set(cacheKey, { createdAt: Date.now(), payload });

    // Keep the in-memory cache bounded.
    if (nearbyCache.size > 100) {
      const oldestKey = nearbyCache.keys().next().value;
      nearbyCache.delete(oldestKey);
    }

    return res.json(payload);
  } catch (error) {
    console.error('Nearby OpenStreetMap lookup failed:', error.message);
    return res.status(502).json({
      success: false,
      message: 'The live map-data service is temporarily unavailable. Please retry in a minute.',
      detail: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

// Send a real email OTP.
/* Notification emails: only ever sent to the address that passed OTP sign-in. */
const signature = v => crypto.createHmac('sha256', 'notify:' + process.env.BREVO_API_KEY).update(v).digest('hex');
function signToken(email) {
  const v = Buffer.from(JSON.stringify([email, Date.now() + 7 * 864e5])).toString('base64url');
  return v + '.' + signature(v);
}
app.post('/api/notify', rateLimit({ windowMs: 60 * 60 * 1000, max: 60 }), async (req, res) => {
  const [v = '', sig = ''] = String(req.body?.token || '').split('.');
  const good = signature(v);
  if (sig.length !== good.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good))) return res.sendStatus(401);
  const [email, expires] = JSON.parse(Buffer.from(v, 'base64url').toString());
  if (Date.now() > expires) return res.sendStatus(401);
  try {
    const sent = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': process.env.BREVO_API_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({
        sender: { name: process.env.BREVO_SENDER_NAME, email: process.env.BREVO_SENDER_EMAIL },
        to: [{ email }],
        subject: '[ULPIN] ' + String(req.body.subject || 'Notification').slice(0, 150),
        textContent: String(req.body.text || '').slice(0, 2000)
      })
    });
    res.sendStatus(sent.ok ? 204 : 502);
  } catch (error) {
    console.error('Notification email failed:', error.message);
    res.sendStatus(502);
  }
});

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
    message: 'Email verified successfully.', token: signToken(email)
  });
});

/* Type a place name: find it, fetch its mapped data and save it automatically. */
const PLACES_DIR = path.join(__dirname, 'place-data');

app.get('/api/place', nearbyLimiter, async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 120);
  if (q.length < 3) {
    return res.status(400).json({ success: false, message: 'Enter a place name.' });
  }
  const file = path.join(PLACES_DIR,
    crypto.createHash('sha1').update(q.toLowerCase()).digest('hex') + '.json');

  try {
    return res.json(JSON.parse(await fs.readFile(file, 'utf8')));
  } catch (_notSaved) { /* not fetched yet */ }

  try {
    const found = await fetch('https://nominatim.openstreetmap.org/search?format=json&limit=1&q=' +
      encodeURIComponent(q), {
      headers: { 'user-agent': 'ULPIN-Property-Mapping/1.1 (+https://threed-property-extensive-mapping-system-wr4u.onrender.com)' },
      signal: AbortSignal.timeout(15000)
    });
    if (!found.ok) throw new Error('Place search failed: HTTP ' + found.status);
    const [hit] = await found.json();
    if (!hit) return res.status(404).json({ success: false, message: 'Place not found.' });

    const lat = Number(hit.lat), lng = Number(hit.lon);
    const osm = await requestOverpass(buildOverpassQuery(lat, lng, 1000));
    const places = osm.elements
      .map(el => normalizeOsmElement(el, lat, lng))
      .filter(Boolean)
      .sort((a, b) => a.distanceKm - b.distanceKm)
      .slice(0, NEARBY_RESULT_LIMIT);

    const payload = { success: true, query: q, name: hit.display_name, lat, lng,
      radiusKm: 1, fetchedAt: new Date().toISOString(), source: 'OpenStreetMap', places };
    try {
      await fs.mkdir(PLACES_DIR, { recursive: true });
      await fs.writeFile(file, JSON.stringify(payload));
    } catch (error) {
      console.error('Could not save place data:', error.message);
    }
    res.json(payload);
  } catch (error) {
    console.error('Place fetch error:', error.message);
    res.status(502).json({ success: false, message: 'Map services are unavailable. Try again shortly.' });
  }
});


/* ------------------------------------------------------------------
   GOVERNMENT OFFICIAL REGISTRATION AND ADMIN APPROVAL
   OFFICIAL_REGISTRY_JSON is a server-only allow-list of valid official
   employee IDs, departments, official emails and unique invitation codes.
   Pending applications and decisions are persisted under DATA_DIR.
------------------------------------------------------------------- */

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const OFFICIAL_STORE_FILE = path.join(DATA_DIR, 'official-applications.json');
const officialApplyLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-7',
  legacyHeaders: false
});

async function readOfficialApplications() {
  try {
    const parsed = JSON.parse(await fs.readFile(OFFICIAL_STORE_FILE, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

async function writeOfficialApplications(records) {
  await fs.mkdir(DATA_DIR, { recursive: true });
  const tempFile = OFFICIAL_STORE_FILE + '.tmp';
  await fs.writeFile(tempFile, JSON.stringify(records, null, 2), { mode: 0o600 });
  await fs.rename(tempFile, OFFICIAL_STORE_FILE);
}

function normalizeEmployeeId(value) {
  return String(value || '').trim().toUpperCase();
}

function safeEqualText(a, b) {
  const left = Buffer.from(String(a || ''), 'utf8');
  const right = Buffer.from(String(b || ''), 'utf8');
  return left.length === right.length && left.length > 0 &&
    crypto.timingSafeEqual(left, right);
}

function getOfficialRegistry() {
  try {
    const registry = JSON.parse(process.env.OFFICIAL_REGISTRY_JSON || '[]');
    return Array.isArray(registry) ? registry : [];
  } catch (_) {
    return [];
  }
}

function adminAuthorized(req) {
  const expected = process.env.ADMIN_APPROVAL_TOKEN;
  const supplied = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  return Boolean(expected && supplied && safeEqualText(expected, supplied));
}

app.post('/api/official/apply', officialApplyLimiter, async (req, res) => {
  const fullName = String(req.body?.fullName || '').trim().slice(0, 100);
  const username = String(req.body?.username || '').trim().slice(0, 32);
  const email = normalizeEmail(req.body?.email);
  const employeeId = normalizeEmployeeId(req.body?.employeeId);
  const department = String(req.body?.department || '').trim().slice(0, 100);
  const designation = String(req.body?.designation || '').trim().slice(0, 100);
  const invitationCode = String(req.body?.invitationCode || '').trim();

  if (!fullName || !username || !validEmail(email) || !employeeId ||
      !department || !designation || !invitationCode) {
    return res.status(400).json({
      success: false,
      message: 'Complete all Government Official verification fields.'
    });
  }

  const match = getOfficialRegistry().find(entry =>
    normalizeEmployeeId(entry.employeeId) === employeeId &&
    normalizeEmail(entry.email) === email &&
    String(entry.department || '').trim().toLowerCase() === department.toLowerCase() &&
    safeEqualText(entry.invitationCode, invitationCode)
  );

  if (!match) {
    return res.status(403).json({
      success: false,
      message: 'Official verification failed. Check the employee ID, department, government email and invitation code with your administrator.'
    });
  }

  try {
    const records = await readOfficialApplications();
    const existing = records.find(record => record.employeeId === employeeId);
    if (existing) {
      if (existing.status === 'approved') {
        return res.json({ success: true, status: 'approved', message: 'This official account is already approved.' });
      }
      if (existing.status === 'pending') {
        return res.json({ success: true, status: 'pending', message: 'Your application is already awaiting administrator approval.' });
      }
      return res.status(409).json({
        success: false,
        message: 'A previous application for this employee ID was rejected. Contact the administrator.'
      });
    }

    const application = {
      id: crypto.randomUUID(),
      fullName,
      username,
      email,
      employeeId,
      department,
      designation,
      status: 'pending',
      submittedAt: new Date().toISOString(),
      reviewedAt: null
    };
    records.push(application);
    await writeOfficialApplications(records);

    return res.status(201).json({
      success: true,
      status: 'pending',
      message: 'Official details verified. Your application is awaiting administrator approval.'
    });
  } catch (error) {
    console.error('Could not save official application:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Could not save your application. Please try again later.'
    });
  }
});

app.post('/api/official/status', verifyLimiter, async (req, res) => {
  const employeeId = normalizeEmployeeId(req.body?.employeeId);
  const email = normalizeEmail(req.body?.email);
  if (!employeeId || !validEmail(email)) {
    return res.status(400).json({ success: false, message: 'Employee ID and registered email are required.' });
  }

  try {
    const records = await readOfficialApplications();
    const record = records.find(item =>
      item.employeeId === employeeId && item.email === email
    );
    if (!record) {
      return res.status(404).json({ success: false, message: 'No official application was found for this account.' });
    }
    return res.json({ success: true, status: record.status });
  } catch (error) {
    console.error('Could not read official status:', error.message);
    return res.status(500).json({ success: false, message: 'Could not check approval status.' });
  }
});

app.get('/api/admin/official-applications', async (req, res) => {
  if (!adminAuthorized(req)) {
    return res.status(401).json({ success: false, message: 'Administrator authorization required.' });
  }
  try {
    const records = await readOfficialApplications();
    return res.json({
      success: true,
      applications: records.filter(record => record.status === 'pending')
    });
  } catch (error) {
    console.error('Could not list official applications:', error.message);
    return res.status(500).json({ success: false, message: 'Could not load applications.' });
  }
});

app.post('/api/admin/official-applications/:id/decision', async (req, res) => {
  if (!adminAuthorized(req)) {
    return res.status(401).json({ success: false, message: 'Administrator authorization required.' });
  }
  const decision = String(req.body?.decision || '').toLowerCase();
  if (!['approved', 'rejected'].includes(decision)) {
    return res.status(400).json({ success: false, message: 'Decision must be approved or rejected.' });
  }
  try {
    const records = await readOfficialApplications();
    const record = records.find(item => item.id === req.params.id);
    if (!record) {
      return res.status(404).json({ success: false, message: 'Application not found.' });
    }
    record.status = decision;
    record.reviewedAt = new Date().toISOString();
    await writeOfficialApplications(records);
    return res.json({ success: true, status: record.status, employeeId: record.employeeId });
  } catch (error) {
    console.error('Could not update official application:', error.message);
    return res.status(500).json({ success: false, message: 'Could not update application.' });
  }
});


/* ------------------------------------------------------------------
   AI LAND INTELLIGENCE
   Real OSM footprints/land-use polygons + explicitly synthetic demo
   properties for locations where mapped data is sparse.
   OSM is not a cadastral/title/sale-status source.
------------------------------------------------------------------- */
const landIntelCache = new Map();
const LAND_INTEL_MAX_RADIUS_KM = 5;

function buildLandIntelQuery(lat, lng, radiusMeters) {
  return `
[out:json][timeout:45];
(
  way(around:${radiusMeters},${lat},${lng})["building"];
  way(around:${radiusMeters},${lat},${lng})["landuse"~"^(allotments|greenfield|brownfield|residential|commercial|retail|farmland|meadow|grass|construction)$"];
  relation(around:${radiusMeters},${lat},${lng})["building"];
  relation(around:${radiusMeters},${lat},${lng})["landuse"~"^(allotments|greenfield|brownfield|residential|commercial|retail|farmland|meadow|grass|construction)$"];
);
out center tags geom;
`;
}

function stableHash(text) {
  return crypto.createHash('sha256').update(String(text)).digest().readUInt32BE(0);
}

function makeSyntheticDemo(query, lat, lng, radiusKm, count = 14) {
  // Deterministic location-seeded examples. Never represent as real parcels.
  let seed = stableHash(query.toLowerCase());
  const rand = () => {
    seed = (1664525 * seed + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const types = ['house', 'apartment', 'shop', 'complex', 'land'];
  const names = {
    house: ['Demo Independent House', 'Demo Villa', 'Demo Duplex'],
    apartment: ['Demo Apartment Residence', 'Demo Flats Block', 'Demo Residential Tower'],
    shop: ['Demo Street Shop', 'Demo Retail Unit'],
    complex: ['Demo Commercial Complex', 'Demo Mixed-use Block'],
    land: ['Demo Sample Plot', 'Demo Layout Parcel']
  };
  const spread = Math.max(0.12, Math.min(radiusKm * 0.62, 1.8));
  const cosLat = Math.max(0.2, Math.cos(lat * Math.PI / 180));
  return Array.from({ length: count }, (_, i) => {
    const type = types[Math.floor(rand() * types.length)];
    const dLat = (rand() - 0.5) * 2 * spread / 111;
    const dLng = (rand() - 0.5) * 2 * spread / (111 * cosLat);
    const width = 9 + rand() * 19;
    const depth = 10 + rand() * 23;
    const floors = type === 'house' ? 1 + Math.floor(rand() * 3)
      : type === 'apartment' ? 3 + Math.floor(rand() * 9)
      : type === 'complex' ? 2 + Math.floor(rand() * 5)
      : type === 'shop' ? 1 + Math.floor(rand() * 2) : 0;
    const status = type === 'land' ? 'Unverified demo plot' : 'Demo building';
    return {
      id: `DEMO-${stableHash(query).toString(16).toUpperCase()}-${String(i + 1).padStart(3, '0')}`,
      name: names[type][Math.floor(rand() * names[type].length)] + ` ${i + 1}`,
      category: type,
      lat: lat + dLat,
      lng: lng + dLng,
      levels: floors,
      heightM: floors ? floors * 3.2 : 0,
      footprint: [
        [lng + dLng, lat + dLat],
        [lng + dLng + width / (111000 * cosLat), lat + dLat],
        [lng + dLng + width / (111000 * cosLat), lat + dLat + depth / 111000],
        [lng + dLng, lat + dLat + depth / 111000]
      ],
      footprintM: { width: Number(width.toFixed(1)), depth: Number(depth.toFixed(1)) },
      dataOrigin: 'synthetic-demo',
      dataLabel: 'SIMULATED DEMO — NOT A REAL PROPERTY',
      ownershipStatus: 'unknown',
      saleStatus: 'unknown',
      vacancyStatus: 'not assessed',
      layoutStatus: 'AI-generated estimated layout',
      estimatedValueINR: Math.round((800000 + rand() * 8500000) / 10000) * 10000,
      address: query,
      source: 'ULPIN synthetic demo generator'
    };
  });
}

function normalizeLandIntelElement(el, originLat, originLng) {
  const tags = el.tags || {};
  const center = el.center || (el.geometry && el.geometry.length
    ? { lat: el.geometry.reduce((s, p) => s + p.lat, 0) / el.geometry.length,
        lon: el.geometry.reduce((s, p) => s + p.lon, 0) / el.geometry.length }
    : null);
  if (!center || !Number.isFinite(Number(center.lat)) || !Number.isFinite(Number(center.lon))) return null;
  const geometry = Array.isArray(el.geometry)
    ? el.geometry.filter(p => Number.isFinite(p.lat) && Number.isFinite(p.lon))
        .map(p => [p.lon, p.lat])
    : [];
  const isBuilding = Boolean(tags.building);
  const landuse = String(tags.landuse || '').toLowerCase();
  const building = String(tags.building || '').toLowerCase();
  let category = 'building';
  if (tags.shop || building === 'retail') category = 'shop';
  else if (building === 'apartments' || building === 'residential' && Number(tags['building:levels'] || 1) > 2) category = 'apartment';
  else if (building === 'house' || building === 'detached' || building === 'bungalow' || building === 'terrace' || building === 'semidetached_house') category = 'house';
  else if (building === 'commercial' || building === 'industrial' || building === 'office') category = 'complex';
  else if (!isBuilding) category = 'land';
  const levels = Math.max(0, Math.min(60, Number.parseInt(tags['building:levels'] || tags.levels || (category === 'house' ? 1 : 2), 10) || 0));
  return {
    id: `OSM-${el.type}-${el.id}`,
    name: tags.name || tags['addr:housename'] || (category === 'land' ? `Mapped ${landuse || 'land-use'} area` : `${category[0].toUpperCase()}${category.slice(1)} building`),
    category,
    lat: Number(center.lat),
    lng: Number(center.lon),
    levels,
    heightM: Number.parseFloat(tags.height || tags['building:height'] || '') || (levels ? levels * 3.2 : 0),
    footprint: geometry,
    footprintM: null,
    dataOrigin: 'openstreetmap',
    dataLabel: 'REAL MAPPED FEATURE — OSM',
    ownershipStatus: 'not provided by OSM',
    saleStatus: 'unknown',
    vacancyStatus: category === 'land' && ['greenfield','brownfield'].includes(landuse)
      ? 'mapped land-use; vacancy not verified' : 'not assessed',
    layoutStatus: isBuilding ? 'AI-generated estimated layout unless verified plans supplied' : 'not applicable',
    address: [tags['addr:housenumber'], tags['addr:street'], tags['addr:suburb'], tags['addr:city']].filter(Boolean).join(', '),
    source: 'OpenStreetMap',
    sourceUrl: `https://www.openstreetmap.org/${el.type}/${el.id}`,
    tags
  };
}

app.get('/api/land-intelligence', nearbyLimiter, async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 140);
  const radiusKm = Number(req.query.radiusKm || 1.5);
  if (q.length < 3 || !Number.isFinite(radiusKm) || radiusKm < 0.3 || radiusKm > LAND_INTEL_MAX_RADIUS_KM) {
    return res.status(400).json({ success: false, message: 'Enter a location and choose a radius from 0.3 to 5 km.' });
  }
  const cacheKey = `${q.toLowerCase()}|${radiusKm}`;
  const cached = landIntelCache.get(cacheKey);
  if (cached && Date.now() - cached.at < 5 * 60 * 1000) return res.json({ ...cached.data, cached: true });

  try {
    const geoResponse = await fetch(
      'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=' + encodeURIComponent(q),
      { headers: { 'user-agent': 'ULPIN-Land-Intelligence/1.0 (property mapping prototype)' }, signal: AbortSignal.timeout(15000) }
    );
    if (!geoResponse.ok) throw new Error(`Geocoding failed: HTTP ${geoResponse.status}`);
    const [hit] = await geoResponse.json();
    if (!hit) return res.status(404).json({ success: false, message: 'Location not found. Try a more specific locality, city and state.' });
    const lat = Number(hit.lat), lng = Number(hit.lon);
    const osm = await requestOverpass(buildLandIntelQuery(lat, lng, Math.round(radiusKm * 1000)));
    const seen = new Set();
    const realFeatures = [];
    for (const el of osm.elements || []) {
      const id = `${el.type}/${el.id}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const item = normalizeLandIntelElement(el, lat, lng);
      if (!item) continue;
      const d = distanceKm(lat, lng, item.lat, item.lng);
      if (d <= radiusKm && (item.footprint.length >= 3 || item.category === 'land')) {
        item.distanceKm = Number(d.toFixed(2));
        realFeatures.push(item);
      }
      if (realFeatures.length >= 650) break;
    }
    const demo = makeSyntheticDemo(q, lat, lng, radiusKm, Math.max(10, Math.min(24, 24 - Math.min(realFeatures.length, 14))));
    for (const item of demo) {
      item.distanceKm = Number(distanceKm(lat, lng, item.lat, item.lng).toFixed(2));
    }
    const features = [...realFeatures, ...demo].sort((a,b) => a.distanceKm - b.distanceKm);
    const counts = {
      realMapped: realFeatures.length,
      syntheticDemo: demo.length,
      buildings: features.filter(x => ['house','apartment','shop','complex','building'].includes(x.category)).length,
      mappedLandUseAreas: realFeatures.filter(x => x.category === 'land').length,
      potentialVacantLand: realFeatures.filter(x => x.category === 'land' && /greenfield|brownfield/.test(String(x.tags?.landuse || ''))).length,
      verifiedUnsold: 0
    };
    const data = {
      success: true, query: q, location: hit.display_name, center: { lat, lng }, radiusKm,
      generatedAt: new Date().toISOString(), counts, features,
      notices: [
        'OpenStreetMap features are mapped features, not official cadastral parcels or proof of ownership.',
        'Vacant-looking or greenfield/brownfield land is only a candidate for field/record verification.',
        'No property is marked verified unsold: that requires authorized land-title and transaction/listing data.',
        'Synthetic demo buildings and plots are fictional and must not be used as real property records.'
      ],
      attribution: '© OpenStreetMap contributors'
    };
    landIntelCache.set(cacheKey, { at: Date.now(), data });
    if (landIntelCache.size > 40) landIntelCache.delete(landIntelCache.keys().next().value);
    return res.json(data);
  } catch (error) {
    console.error('Land intelligence lookup failed:', error.message);
    return res.status(502).json({
      success: false,
      message: 'Could not retrieve map data right now. Please retry shortly.',
      detail: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});


// Simple backend health check.
app.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    emailConfigured: Boolean(
      process.env.BREVO_API_KEY &&
      process.env.BREVO_SENDER_EMAIL &&
      process.env.BREVO_SENDER_NAME
    ),
    nearbyData: 'OpenStreetMap / Overpass API',
    nearbyRadiusKm: NEARBY_RADIUS_MAX_KM,
    officialRegistryConfigured: getOfficialRegistry().length > 0,
    officialApprovalStorage: 'server-side file store'
  });
});

const PORT = Number(process.env.PORT || 3000);

app.listen(PORT, '0.0.0.0', () => {
  console.log(`ULPIN server listening on port ${PORT}`);
});
