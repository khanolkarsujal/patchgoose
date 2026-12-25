# Progress Tracker

Update after every meaningful change.

## Current Phase

- Municipal Corporation Role-Based Workflow, Dedicated Live Civic Map & Real Civic Assets Complete

## Current Goal

- Live server verification (`uvicorn main:app --reload`).

## Completed

- Prototype MVP: SQLite schema (`db.py`), business rules (`rules.py`), FastAPI routes (`main.py`).
- Security Suite (`config.py`, `security.py`, `auth.py`, `audit.py`, `backup.py`): Argon2id auth, HttpOnly cookies, RBAC, sliding-window rate limiting, Pillow image re-encoding & EXIF stripping, dHash perceptual hashing, GPS accuracy/timestamp/velocity checks, QR tokens, append-only `audit_logs`, citizen privacy, and encrypted backups.
- Multilingual UI (`static/i18n.js`, `static/languages/{en,hi,mr}.json`) with Devanagari font support.
- Google Maps integration (`static/maps.js`) with automatic OpenStreetMap/Leaflet fallback.
- Section 17 Role-Based Login & Municipal Workflow:
  - 5 separated roles (`Citizen`, `Department Officer`, `Municipal Corporation Admin`, `Field Verifier`, `Super Admin`) with Citizen registration, role-scoped login, password reset, and notifications.
  - Added `drainage` and `other` categories, complaint `title`, `progress_note`, and `verify_evidence_photo`.
  - Dedicated **Live Civic Map** window (`/map`, `static/map.html`, `static/map-page.js`) with Street/Satellite/Terrain controls, Street View, Fullscreen, Search, Current Location, Category/Status/Severity filters, synchronized sidebar, role-based visibility (`/api/map/complaints`), and Pick-Location-from-Map reporting.
- Section 18 Real-World Photography (`static/images/` + `ATTRIBUTION.md`): compressed openly licensed Indian civic photographs from Wikimedia Commons.
- Camera-Only Media & Security Enforcement (`security.py`, `main.py`, `static/app.js`, `static/admin.js`):
  - Enforced `REQUIRE_CAMERA_ONLY` for live camera photo (`getUserMedia`) and optional live video (`MediaRecorder`, WebM/MP4 up to 15 MB) capture with server-side signature, Pillow/EXIF validation, and `audit_logs` recording.
  - Added immediate `#security-alert-modal` popups whenever invalid/XSS, rate-limit, auth-lockout, GPS/distance, duplicate, or upload violations hit backend security controls.
  - Upgraded UI layouts: Municipal Corporation sidebar dashboard (`/admin`), full-width workspace, aligned 3×2 role selection grid, separate-window section links, Satellite (Esri `World_Imagery`) & Terrain (`OpenTopoMap`) layers with Nominatim search/reverse geocoding, and updated EN/HI/MR hero headline.
- Expanded automated tests (`tests/test_rules.py`, `tests/test_security_and_workflows.py`, `tests/test_multilingual_and_frontend.py`, `tests/test_municipal_journey.py`).

## In Progress

- Final verification and clean commit on `main`.

## Next Up

1. Run `..\.venv\Scripts\python.exe -m pytest -v` and verify live demo logins on `uvicorn main:app --host 127.0.0.1 --port 8000`.

## Open Questions

- Should multi-verifier quorum (>1 independent verifier) be required for high-severity complaints in a future release?

## Architecture Decisions

- FastAPI + SQLite + plain JavaScript (`i18n.js`, `maps.js`, `map-page.js`): clean module boundaries, no build step.
- Citizen registration hardcodes `role = 'Citizen'` on the backend; staff accounts are provisioned only by `Super Admin` or `Municipal Corporation Admin`.
- `Live Civic Map` opens at `/map` in a dedicated browser tab and shares the isolated `maps.js` adapter.
