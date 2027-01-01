# ULPIN Property Finder patch

This patch is based on the supplied repository ZIP. It contains a modified server.js and three new frontend files, one new route and SQL. It does not contain .env or credentials. Back up your repository and apply on a branch. If server.js has changed since the ZIP, merge only the new app.use line rather than replacing it.

## Install
1. Extract this ZIP. Copy the contents into the root of your repository, preserving the `01. prototype` and `09. routes` folder names. Replace server.js only if based on the same revision. No npm dependency changes are needed (Node 20+).
2. Commit to your feature branch. Deploy a test Render service from that branch or merge after testing.
3. Open /property-finder.html on the deployed service. Existing index.html is unchanged; use Back to prototype to return.
4. For listings, create a Supabase project. Run property-listings.sql in SQL Editor. Add real, consented listings in Table Editor, set status to published, and supply coordinates and source URL. Use INR and monthly rent. Drafts are not visible.
5. In Render Environment set SUPABASE_URL to your project URL and SUPABASE_ANON_KEY to the project's anon/public key. Never use a service-role key. Redeploy. Without these values the UI reports database not configured.
6. Search a place and select radius; press Search again after changing radius. Filters apply to published listings. Mapped features are optional, grey, and only shown with no type/transaction filter. Green markers are listings. Source links and estimated 3D viewer are available in cards and popups.

## Limitations
This is a discovery dashboard, not a trained AI model or a live feed of all vacancies. It uses the existing /api/place and /api/nearby endpoints. The former also fetches 1 km of map data during first lookup; public map services can fail or rate-limit. Place search takes the first geocoder result; use a specific locality and state. The nearby endpoint is capped and may return partial results. OSM features are not proof of vacancy or ownership. Listing data must be entered by an administrator or supplied through a separately authorized feed. No scraping or automated vacancy verification is included. The 3D viewer is the existing procedural demo; its floors/layout are estimates, not actual plans. Map tiles and Leaflet require internet access. For production, configure compliant geocoding/tile services, persistent storage, monitoring, and a licensed listing feed; the public OSM services have usage policies. No ownership data is collected or displayed.

## Files
- server.js: adds the property-finder router after JSON middleware.
- 09. routes/property-finder.js: read-only Supabase listing search by radius.
- 01. prototype/property-finder.html, .css, .js: dashboard and map.
- property-listings.sql: database schema and published-only read policy.
