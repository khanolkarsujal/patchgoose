# Patchgoose

Patchgoose is a secure, multilingual civic issue reporting and verification platform for problems such as potholes, garbage, broken streetlights, and water leaks. A complaint is never closed just because an official marks it done—it only closes when someone physically near the location confirms the fix.

---

## Key Capabilities

1. **Report & Duplicate Detection**: Citizens register/log in and report issues in English, हिन्दी, or मराठी across 6 categories (`Road / Pothole`, `Garbage`, `Water Leak`, `Streetlight`, `Drainage`, `Other`) with live camera-only photo & optional video evidence, title, severity (`1–5`), description, and confirmed pin. Same-category open complaints within **50 m** are surfaced for support instead of duplicating.
2. **Department Assignment & Evidence**: Authorised staff (`Department Officer`, `Municipal Corporation Admin`, `Super Admin`) sign in via Argon2id session authentication, assign complaints to municipal departments, upload sanitized "after" photos (`Open` → `Assigned` → `Awaiting verification`), and monitor analytics via the Municipal Corporation dashboard (`/admin`).
3. **On-Site Verification**: A `Field Verifier` or eligible `Citizen` within **100 m** compares before/after evidence (with optional on-site QR code) and taps **Fixed** (`Closed`) or **Still Broken** (`Open` with `+15` Honk Level).
4. **Honk Level Formula**:
   ```
   honk_level = (severity × 10) + (supporters × 5) + (reopens × 15) + days_open
   ```
5. **Ten Security Controls & Live Security Alerts**: Argon2id authentication & HttpOnly cookies, 5-role RBAC (`Citizen`, `Department Officer`, `Municipal Corporation Admin`, `Field Verifier`, `Super Admin`), sliding-window rate limiting (`429`), GPS accuracy/timestamp/velocity checks, camera-only photo/video validation with Pillow EXIF stripping & dHash perceptual hashing, parameterised SQLite + XSS rejection + whitelisted sorting, anomaly flagging, append-only `audit_logs`, citizen privacy & retention, encrypted backups (`backup.py`), and immediate frontend security alert popups.
6. **Live Civic Map (`/map`)**: Isolated in `static/maps.js` and `static/map-page.js` with Google Maps JavaScript API and automatic Leaflet/OSM + Esri Satellite + OpenTopoMap Terrain + Nominatim fallback, category markers, fullscreen mode, Pick-Location-from-Map reporting, and Driving/Walking/Cycling Directions links.

---

## Project Structure

- `config.py` — Environment configuration and security/rate-limit defaults
- `main.py` — FastAPI API routes, RBAC checks, rate limiting, and static file serving
- `db.py` — SQLite schema, safe migrations, and parameterised queries
- `rules.py` — Haversine distance, 50 m duplicate check, Honk Level, and status transitions
- `security.py` — Pillow image sanitization/EXIF removal, dHash, rate limiter, GPS & anomaly checks
- `auth.py` — Argon2id hashing, session cookies, lockout, and role verification
- `audit.py` — Append-only audit logging with secret redaction
- `backup.py` — Encrypted database + `uploads/` backup, verification, and restore CLI
- `static/` — `index.html`, `admin.html`, `styles.css`, `app.js`, `admin.js`, `i18n.js`, `maps.js`, `languages/{en,hi,mr}.json`
- `tests/` — Automated unit, security, workflow, backup, and multilingual tests

---

## Quick Start

1. Copy `.env.example` to `.env` and configure `SESSION_SECRET`, `BOOTSTRAP_ADMIN_USERNAME`, `BOOTSTRAP_ADMIN_PASSWORD`, `BACKUP_ENCRYPTION_KEY`, and `GOOGLE_MAPS_API_KEY`.
2. Install dependencies:
   ```powershell
   python -m pip install -r requirements.txt
   ```
3. Run tests:
   ```powershell
   python -m pytest -v
   ```
4. Start the server:
   ```powershell
   uvicorn main:app --reload
   ```
