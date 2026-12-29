// Express route that guards unit layouts.  npm i express express-rate-limit
// Assumes your login sets req.session.user = { id, role } on the SERVER after OTP check.
import express from 'express';
import rateLimit from 'express-rate-limit';

export function layoutRoutes(db) { // db: your own data functions
  const router = express.Router();
  router.use(rateLimit({ windowMs: 15 * 60 * 1000, limit: 30 }));

  router.get('/buildings/:b/units/:floor/:unit', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const user = req.session?.user;
    if (!user) return res.status(401).json({ error: 'Sign in first' });
    try {
      const { b, floor, unit } = req.params;
      // true only for the owner, a current tenant, someone the owner granted,
      // or an official assigned to this area. Anything else is refused.
      const allowed = await db.canViewUnit(user, b, floor, unit);
      await db.audit({ user: user.id, b, floor, unit, allowed, ip: req.ip, at: new Date() });
      if (!allowed) return res.status(403).json({ error: 'No access to this unit' });
      const layout = await db.getLayout(b, floor, unit);
      if (!layout) return res.status(404).json({ error: 'No layout on record' });
      res.json(layout);
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: 'Could not load layout' });
    }
  });
  return router;
}
