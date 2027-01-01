const express = require('express');
const router = express.Router();
const rateLimit = require('express-rate-limit');
const limit = rateLimit({ windowMs: 60000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false });
function distance(a,b,c,d) {
  const r = Math.PI/180, x = Math.sin((c-a)*r/2)**2 + Math.cos(a*r)*Math.cos(c*r)*Math.sin((d-b)*r/2)**2;
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(x)));
}
// Read only: only published, explicitly shared listings are exposed by the database policy.
router.get('/listings', limit, async (req,res) => {
  const lat=Number(req.query.lat), lng=Number(req.query.lng), radius=Number(req.query.radiusKm);
  if (!req.query.lat || !req.query.lng || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat)>90 || Math.abs(lng)>180 || ![1,3,5,10].includes(radius)) return res.status(400).json({error:'Invalid coordinates or radius.'});
  const url=process.env.SUPABASE_URL, key=process.env.SUPABASE_ANON_KEY;
  if (!url || !key) return res.json({configured:false,listings:[],message:'Listing database not configured.'});
  try {
    // Bounding box followed by exact distance; split at the date line if needed.
    const delta=radius/111.0, lonDelta=Math.min(180,delta/Math.max(0.00001,Math.cos(lat*Math.PI/180)));
    const base=new URL('/rest/v1/property_listings',url);
    base.searchParams.set('select','id,title,property_type,transaction_type,latitude,longitude,price,area_sqft,bedrooms,source_url,updated_at');
    base.searchParams.set('status','eq.published');
    base.searchParams.append('latitude','gte.'+Math.max(-90,lat-delta));
    base.searchParams.append('latitude','lte.'+Math.min(90,lat+delta));
    const lo=lng-lonDelta, hi=lng+lonDelta;
    if(lonDelta<180) {
      if(lo < -180) base.searchParams.set('or',`(longitude.gte.${lo+360},longitude.lte.${hi})`);
      else if(hi > 180) base.searchParams.set('or',`(longitude.gte.${lo},longitude.lte.${hi-360})`);
      else {base.searchParams.append('longitude','gte.'+lo);base.searchParams.append('longitude','lte.'+hi);}
    }
    base.searchParams.set('order','id.asc');
    const listings=[]; let offset=0, truncated=false;
    for (;offset<5000;offset+=500) {
      const u=new URL(base);u.searchParams.set('limit','500');u.searchParams.set('offset',String(offset));
      const response=await fetch(u,{headers:{apikey:key,Authorization:`Bearer ${key}`},signal:AbortSignal.timeout(15000)});
      if(!response.ok) throw new Error('Database request failed');
      const rows=await response.json();
      for(const row of rows) {
        const a=Number(row.latitude), b=Number(row.longitude), d=distance(lat,lng,a,b);
        if(Number.isFinite(d)&&d<=radius) listings.push({...row,distanceKm:Number(d.toFixed(2))});
      }
      if(rows.length<500) break;
      if(offset===4500) truncated=true;
    }
    listings.sort((a,b)=>a.distanceKm-b.distanceKm);
    res.json({configured:true,listings,truncated});
  } catch(e) {res.status(502).json({error:'Listing database unavailable. Check configuration and try again.'});}
});
module.exports=router;
