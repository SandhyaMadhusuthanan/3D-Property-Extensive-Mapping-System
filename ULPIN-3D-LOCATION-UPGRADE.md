# ULPIN 3D + automatic location upgrade

## Included changes

- The existing MapLibre map, dashboard, login and OTP flow are retained.
- Clicking a mapped building on the Overview Map opens `shape.html` with its selected map geometry and available building attributes.
- The 3D viewer now builds a complete exterior from the mapped polygon, with generated facade windows, roof details and optional balcony details.
- The viewer includes exterior and floor-cutaway modes, floor selection, camera viewpoints, reset and fullscreen controls.
- The floor cutaway currently uses an illustrative room arrangement. It is not a surveyed floor plan. Connect approved architectural plans or verified unit records before presenting room boundaries as authoritative.
- `/api/nearby` now requests OSM way geometry and returns mapped footprints when available.
- After GPS/manual location selection, the frontend requests nearby OpenStreetMap features and uses those results in the apartment, house, shop, complex and land-use lists instead of leaving Salem sample cards in place.
- Live map features are labelled as OpenStreetMap records. Ownership, occupancy, Aadhaar, title and ULPIN are not inferred from OSM.

## Run locally

1. Install Node.js 20 or newer.
2. Copy `.env.example` to `.env` and enter your own Brevo credentials.
3. Run `npm install`.
4. Run `npm start`.
5. Open `http://localhost:3000`.
6. Allow location access in the browser. Geolocation requires HTTPS in deployed environments (localhost is allowed for local development).

## Deployment

Set `BREVO_API_KEY`, `BREVO_SENDER_EMAIL`, `BREVO_SENDER_NAME`, and `PORT` as environment variables in your hosting provider. Do not upload `.env` to GitHub or include live API keys in a project archive.

## Data and accuracy notes

- OpenStreetMap coverage varies by locality. Some buildings may have no footprint, height, floor count or category tags.
- A building with no mapped height or floor count uses an explicitly estimated height/floor count for visualisation.
- Generated windows, balconies and internal room partitions are illustrative. They are not proof of the building's actual architecture.
- OSM land-use areas are not cadastral parcels. OSM data is not an authoritative source for private ownership or legal property records.
