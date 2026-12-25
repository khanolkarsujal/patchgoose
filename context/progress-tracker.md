# Progress Tracker

Update after every meaningful change.

## Current Phase

- Prototype MVP Complete

## Current Goal

- Manual browser smoke test & demo video.

## Completed

- Setup, SQLite schema (`db.py`), business rules (`rules.py`), and FastAPI serving `static/` (`main.py`).
- Report form with JPEG/PNG photo upload (max 5 MB) and Leaflet map pin / geolocation.
- Leaflet map, complaint cards, status filters, and detail modal with before/after photos and timeline.
- 50 m same-category duplicate check and 1-per-browser support button.
- Admin queue (`/admin`) sorted by honk level, protected by `ADMIN_KEY` (`X-Admin-Key`), with assignee and "after" photo upload.
- On-site verification ("Fixed" / "Still broken") with server-side 100 m distance enforcement and reopen honk-level boost.
- Labelled sample data seeding (`is_sample = true`) and `tests/test_rules.py` (5/5 passing).
- Expanded civic categories (`drainage_flooding`, `broken_sidewalks`, `traffic_signals`, `illegal_dumping`, and `other` with custom input), AI Write description button (`POST /api/ai/describe` via `GEMINI_API_KEY`), and multi-language Indian UI (`en`, `hi`, `mr`, `ta`, `te`, `kn`, `bn`).

## In Progress

- None.

## Next Up

1. Manual browser walkthrough (`uvicorn main:app`) and demo video.

## Open Questions

- Who are the named admin roles or departments?
- Should more than one verifier be needed after the prototype?

## Architecture Decisions

- FastAPI + SQLite + plain JavaScript: quick to run, no build step.
- No accounts: keeps the demo short. Verification can therefore be gamed.

## Session Notes

- Round 1 deadline: 25 December 2026.
- Added `static/whatsapp.js`, wired WhatsApp forwarding (`en`/`hi`/`mr`) on complaint cards/details and Leaflet `renderHotspots` layer on `saad`.
