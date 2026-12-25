# Code Standards

## General

- Keep modules small with one clear job each.
- Fix root causes; do not stack workarounds.
- Keep business rules in `rules.py`, security controls in `security.py`, auth/RBAC in `auth.py`, audit in `audit.py`, config in `config.py`, and all SQL in `db.py`.

## Python

- Use type hints across functions and return values.
- Use parameterised SQL only; restrict any dynamic sort/filter to explicit whitelists.
- Validate category, severity (1–5), coordinates, and uploaded image bytes before persistence.

## JavaScript

- Plain JavaScript, no framework or build step.
- Insert user text with `textContent`, never `innerHTML`.
- Show translated, clear messages when a request, validation, or location lookup fails.
- Keep Google Maps isolated in `static/maps.js` and translations in `static/i18n.js`.

## Styling

- Use the CSS variables from `ui-context.md`; no hardcoded hex in components.
- Design for a 360 px phone width first, supporting Devanagari fonts (`Noto Sans Devanagari`).

## API Routes

- Parse and validate input with Pydantic/rules before any logic.
- Enforce rate limits and RBAC dependencies before protected operations.
- Return `{ "ok": true, "data": ... }` or `{ "ok": false, "error": "...", "error_code": "..." }`.

## Data and Storage

- Accept only real JPEG or PNG photos (verified via magic bytes + Pillow decode), up to 5 MB.
- Strip EXIF metadata, re-encode with Pillow, and generate random UUID filenames on the server.
- Never store image bytes in SQLite and never publicly expose `browser_id` or raw IP addresses.

## File Organization

- `static/` — pages, styles, scripts, `languages/{en,hi,mr}.json`.
- `uploads/` — sanitized photos (not committed to Git).
- `backups/` — encrypted backup archives (not committed to Git).
- `tests/` — unit, workflow, security, multilingual, and backup tests.
- `context/` — these six files.
