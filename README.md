# Patchgoose

Patchgoose is a civic issue reporting web app for problems such as potholes, garbage, broken streetlights, and water leaks. A complaint is never closed just because an official marks it done—it only closes when someone physically at the location confirms the fix.

Built as a prototype for **VishwaNova 2.0**.

---

## How It Works

1. **Report**: A citizen opens the map, uploads a "before" photo, selects a category and severity (`1–5`), adds a short description, and drops a pin.
2. **Duplicate Check**: If an open complaint of the same category already exists within **50 m**, the citizen is offered to support it instead of creating a duplicate.
3. **Admin Action**: An admin assigns the complaint to a person or department and uploads an "after" photo, moving the status to **Awaiting verification**.
4. **On-Site Verification**: Someone within **100 m** of the complaint compares the before/after photos and taps **Fixed** or **Still broken**.
   - **Fixed** → Status becomes **Closed**.
   - **Still broken** → Reopens the complaint with an increased **Honk Level**.

---

## Key Rules & Mechanics

- **Status Lifecycle**: `Open` → `Assigned` → `Awaiting verification` → `Closed` (or back to `Open` if still broken).
- **Honk Level** (priority score, with breakdown shown per complaint):
  ```
  honk_level = (severity × 10) + (supporters × 5) + (reopens × 15) + days_open
  ```
- **Server-Side Enforcement**: Duplicate radius (`50 m`), verification radius (`100 m`), status transitions, and `ADMIN_KEY` header checks are enforced on the server.

---

## Tech Stack

| Layer | Technology | Role |
| --- | --- | --- |
| Backend | Python 3.11 + FastAPI | API routes, business rules, static file serving |
| Frontend | HTML, CSS, JavaScript | Citizen and admin views (no build step) |
| Map | Leaflet + OpenStreetMap | Pins and location picking |
| Database | SQLite | Complaints, supporters, and event timeline |
| Auth | `ADMIN_KEY` env var | Protects admin actions |

---

## Planned Structure

- `main.py` — FastAPI routes, request validation, and static file serving
- `db.py` — SQLite schema and queries (`complaints`, `supporters`, `events`)
- `rules.py` — Distance calculations, duplicate checks, honk level, and status transitions
- `static/` — `index.html`, `admin.html`, `styles.css`, `app.js`, `admin.js`
- `uploads/` — Stored before/after photos
- `context/` — Project overview, architecture, UI context, coding standards, and progress tracker

---

## Scope

- **In scope**: Citizen map/report/detail views, admin dashboard sorted by honk level, duplicate detection, on-site verification, honk level breakdown, and labelled sample data.
- **Out of scope**: User accounts, AI classification, push notifications, native mobile apps, and government system integrations.
