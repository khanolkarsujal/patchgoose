# Progress Tracker

Update after every meaningful change.

## Current Phase

- Not started

## Current Goal

- Unit 1: project setup and database.

## Completed

- None yet.

## In Progress

- None yet.

## Next Up

1. Setup, schema, FastAPI serving `static/`.
2. Report form with photo and map pin.
3. Map and complaint list.
4. Duplicate check and support button.
5. Admin assign and "after" photo.
6. On-site verification and reopen.
7. Honk level, sample data, styling.
8. Test, README, demo video.

## Open Questions

- Who are the named admin roles or departments?
- Should more than one verifier be needed after the prototype?

## Architecture Decisions

- FastAPI + SQLite + plain JavaScript: quick to run, no build step.
- No accounts: keeps the demo short. Verification can therefore be gamed.

## Session Notes

- Round 1 deadline: 25 December 2026.
- Added `static/whatsapp.js`, minimal `static/index.html`, `static/styles.css`, and `static/app.js` on `saad` with `en`/`hi`/`mr` WhatsApp forwarding and Leaflet `renderHotspots` layer.
