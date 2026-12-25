# Architecture Context

## Stack

| Layer    | Technology                     | Role                                  |
| -------- | ------------------------------ | ------------------------------------- |
| Backend  | Python 3.11 + FastAPI          | API, rules, serves static files       |
| Frontend | HTML, CSS, JavaScript          | Citizen and admin pages               |
| Map      | Leaflet + OpenStreetMap tiles  | Pins and location picking             |
| Database | SQLite                         | Complaints, supporters, events        |
| Auth     | Admin key from `ADMIN_KEY` env | Protects admin actions only           |

## System Boundaries

- `main.py` — routes, request validation, static file serving.
- `db.py` — schema and all database queries.
- `rules.py` — distance, duplicate check, honk level, status changes.
- `static/` — `index.html`, `admin.html`, `styles.css`, `app.js`, `admin.js`.
- `uploads/` — photo files.

## Storage Model

- **SQLite**: `complaints` (category, severity, description, lat, lng, status, assignee, photo paths, reopen count, created time), `supporters` (complaint, browser id), `events` (complaint, action, time).
- **File storage**: before and after photos in `uploads/`. The database stores only their paths.

## Auth and Access Model

- Citizens do not sign in. A random browser id limits one support per browser.
- Admin requests send the admin key in a header. The server checks it.
- Browser location can be faked. This is a known prototype limit.

## Invariants

1. Only an on-site "Fixed" verification can set status to Closed.
2. Allowed statuses: Open → Assigned → Awaiting verification → Closed, or back to Open.
3. Distance and permission checks happen on the server.
4. Honk level = severity × 10 + supporters × 5 + reopens × 15 + days open.
