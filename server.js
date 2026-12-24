require('dotenv').config();

const express = require('express');
const path = require('path');
const crypto = require('crypto');
const fs = require('fs/promises');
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
out center tags;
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
