// GET /api/land?lat=11.02&lng=76.88  -> mapped land areas within 500 m, as GeoJSON
const router = require('express').Router();
const rateLimit = require('express-rate-limit');

const cache = new Map();
const SERVERS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];

// approximate area in square metres of a ring of [lng, lat] points
function areaM2(ring) {
  const k = 111320, c = Math.cos(ring[0][1] * Math.PI / 180);
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i++)
    sum += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  return Math.round(Math.abs(sum) / 2 * k * k * c);
}

router.get('/', rateLimit({ windowMs: 60000, limit: 10 }), async (req, res) => {
  const lat = Number(req.query.lat), lng = Number(req.query.lng);
  if (!req.query.lat || !req.query.lng || !(Math.abs(lat) <= 90) || !(Math.abs(lng) <= 180))
    return res.status(400).json({ error: 'Valid lat and lng needed' });
  const key = `${lat.toFixed(3)},${lng.toFixed(3)}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 86400000) return res.json(hit.data);

  const query = `[out:json][timeout:20];way(around:500,${key})["landuse"];out tags geom 200;`;
  for (const url of SERVERS) {
    try {
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'ULPIN-Property-Mapping/1.1' },
        body: 'data=' + encodeURIComponent(query),
        signal: AbortSignal.timeout(25000)
      });
      if (!r.ok) continue;
      const { elements } = await r.json();
      const features = elements.filter(e => e.geometry?.length > 3).map(e => {
        const ring = e.geometry.map(p => [p.lon, p.lat]);
        const closed = String(ring[0]) === String(ring.at(-1));
        return closed && {
          type: 'Feature',
          properties: { landuse: e.tags.landuse, area: areaM2(ring), source: 'OpenStreetMap' },
          geometry: { type: 'Polygon', coordinates: [ring] }
        };
      }).filter(Boolean);
      const data = { type: 'FeatureCollection', features };
      if (cache.size > 500) cache.clear();
      cache.set(key, { at: Date.now(), data });
      return res.json(data);
    } catch (err) {
      console.error(url, err.message);
    }
  }
  res.status(502).json({ error: 'Map data servers are busy. Try again shortly.' });
});

module.exports = router;
