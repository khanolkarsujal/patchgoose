# Code Standards

## General

- Keep modules small with one job each.
- Fix root causes; do not stack workarounds.
- Keep business rules in `rules.py`, not in routes or pages.

## Python

- Use type hints.
- Use parameterised SQL only.
- Validate category, severity (1-5) and coordinates before use.

## JavaScript

- Plain JavaScript, no framework or build step.
- Insert user text with `textContent`, never `innerHTML`.
- Show a clear message when a request or location lookup fails.

## Styling

- Use the CSS variables from `ui-context.md`; no hardcoded hex in components.
- Design for a 360 px phone width first.

## API Routes

- Parse and validate input before any logic.
- Check the admin key before any admin change.
- Return `{ "ok": true, "data": ... }` or `{ "ok": false, "error": "..." }`.

## Data and Storage

- Accept only JPEG or PNG photos, up to 5 MB.
- Generate file names on the server.
- Never store image bytes in the database.

## File Organization

- `static/` — pages, styles, scripts.
- `uploads/` — photos (not committed to Git).
- `tests/` — tests for `rules.py`.
- `context/` — these six files.
