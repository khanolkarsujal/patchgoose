# Architecture Context

## Stack

| Layer | Technology | Role |
| --- | --- | --- |
| Backend | Python + FastAPI + Pydantic | API routes, validation, static file serving |
| Frontend | HTML, CSS, Vanilla JavaScript | Citizen and admin views (no build step) |
| Map | Google Maps JS API (+ Places, Geocoding, Directions) | Pins, location picker, isolated via `static/maps.js` |
| Database | SQLite | Complaints, supporters, events, users, departments, sessions, audit_logs, verification_attempts |
| Security | Argon2id, HttpOnly cookies, Pillow, Cryptography | Password hashing, RBAC, upload sanitization, encrypted backups |

## System Boundaries

- `config.py` — environment settings, rate limit defaults, Google Maps config, cookie & security settings.
- `main.py` — API routes, Pydantic request validation, static file serving.
- `db.py` — SQLite schema, safe migrations, parameterized queries, transactions.
- `rules.py` — Haversine distance, 50 m duplicate check, Honk Level, status transitions, 100 m verify rule.
- `security.py` — Pillow image decode/re-encode/EXIF removal, dHash perceptual hashing, rate limiter, GPS anomaly checks, privacy hashing.
- `auth.py` — Argon2id password hashing, session token management, lockout, RBAC dependencies.
- `audit.py` — append-only audit logging (`audit_logs`) and Super Admin queries.
- `backup.py` — encrypted SQLite + `uploads/` backup, integrity verification, and restoration.
- `static/` — `index.html`, `admin.html`, `styles.css`, `app.js`, `admin.js`, `i18n.js`, `maps.js`, `languages/{en,hi,mr}.json`.
- `uploads/` — sanitized before/after photos (never stored in SQLite).
- `backups/` — encrypted backup archives (not committed to Git).

## Storage Model

- **SQLite**: `complaints`, `supporters`, `events`, `departments`, `users`, `sessions`, `audit_logs`, `verification_attempts`.
- **File storage**: re-encoded JPEG/PNG photos in `uploads/` with random UUID names; database stores only paths and perceptual hashes.

## Auth and Access Model

- Citizens submit reports, support complaints, and submit public verifications without creating accounts; browser IDs are HMAC-hashed server-side for privacy and never exposed publicly.
- Administrative and verifier actions require Argon2id username/password login backed by HttpOnly, SameSite=Lax (and Secure in HTTPS/production) session cookies and server-side RBAC checks (`Department Admin`, `Verifier`, `Super Admin`).
- Browser GPS cannot guarantee physical presence alone; server enforces coordinate bounds, accuracy thresholds, timestamp freshness, velocity/attempt anomalies, and full verification audit logging.

## Invariants

1. Only an on-site "Fixed" verification (<= 100 m) can set status to `Closed`.
2. Allowed statuses: `Open` → `Assigned` → `Awaiting verification` → `Closed`, or `Awaiting verification` → `Open`.
3. Distance, rate limits, file validation, and RBAC permission checks always happen on the server.
4. Honk level = `(severity × 10) + (supporters × 5) + (reopens × 15) + days_open`.
5. No plaintext passwords, session tokens, or real API keys in code, Git, or audit logs.
