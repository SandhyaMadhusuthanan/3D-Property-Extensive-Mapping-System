# ULPIN AI Land Intelligence — implementation notes

## Immediate JavaScript fix
In `01. prototype/index.html`, `initializeULPINMap()` already declares `const map = ulpinMap` inside the MapLibre `load` callback. The land-overlay block declared it a second time in the same callback. The second declaration has been removed and now reads the center from `ulpinMap` directly.

## What the current project already does
- `/api/place` geocodes a typed place with Nominatim and fetches nearby mapped OpenStreetMap features.
- `/api/nearby` fetches mapped OSM features for a coordinate and radius.
- `/api/land` returns mapped land-use polygons from OSM.
- `/api/property-finder/listings` reads explicitly published listings from a Supabase `property_listings` table.
- The frontend property finder combines mapped features with published listings.

## Important data limitation
OpenStreetMap can show mapped buildings, roads and some land-use polygons. It generally cannot tell whether a private plot is vacant, whether a building is currently unoccupied, or whether an apartment/house is currently available for rent or sale. A building footprint or an `landuse` tag is not proof of vacancy or ownership.

Therefore the application must not label an OSM feature as vacant or available unless that status comes from a verified listing, an owner/agent submission, an authorized government source, or a separately validated detection workflow. Satellite imagery alone cannot reliably establish current vacancy or legal availability.

## Recommended data pipeline
1. Geocode the user's query (Nominatim or a licensed geocoder) and allow the user to confirm the correct result.
2. Fetch OSM buildings, roads, land-use and points of interest for a selectable radius.
3. Query the Supabase `property_listings` table for active, published, opt-in listings, with fields for property type, transaction type, status, coordinates, price, area, source URL and last-verified time.
4. Add owner/agent listing submission and verification, plus expiry/reconfirmation so stale listings are hidden.
5. Use ML only for tasks with training labels and validation data (for example, classifying satellite imagery as likely built-up/open land). Keep model output as a probability and never present it as confirmed legal vacancy.
6. Display separate map layers: mapped buildings, mapped land-use, verified for-sale, verified for-rent, owner-submitted/unverified, and possible open land (AI estimate).
7. Show source, verification date and confidence for every result.

## Supabase listing table
The current backend expects a `property_listings` table with at least:
`id,title,property_type,transaction_type,latitude,longitude,price,area_sqft,bedrooms,source_url,updated_at,status`.
Only rows with `status = 'published'` are returned. Use Supabase Row Level Security so only public, explicitly shared listings can be read. Do not store Aadhaar numbers or private ownership records in this public listings table.

## Environment variables
Keep secrets in Render Environment Variables, not in GitHub:
- `SUPABASE_URL`
- `SUPABASE_ANON_KEY`
- existing email/OTP secrets already used by the project

Never commit `.env` or service-role keys to the public repository.
