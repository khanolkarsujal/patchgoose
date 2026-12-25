# Patchgoose

Patchgoose is a civic issue reporting web app for problems such as potholes, garbage, broken streetlights, water leaks, drainage/flooding, broken sidewalks, traffic signals, illegal dumping, and custom categories. A complaint is never closed just because an official marks it done—it only closes when someone physically at the location confirms the fix.

Built as a prototype for **VishwaNova 2.0**.

---

## How It Works

1. **Report**: A citizen opens the map, uploads a "before" photo, selects a category (or **Other** with a custom name) and severity (`1–5`), writes or generates a description with **AI Write**, and drops a pin.
2. **Duplicate Check**: If an open complaint of the same category already exists within **50 m**, the citizen is offered to support it instead of creating a duplicate.
3. **Admin Action**: An admin assigns the complaint to a person or department and uploads an "after" photo, moving the status to **Awaiting verification**.
4. **On-Site Verification**: Someone within **100 m** of the complaint compares the before/after photos and taps **Fixed** or **Still broken**.
   - **Fixed** → Status becomes **Closed**.
   - **Still broken** → Reopens the complaint with an increased **Honk Level**.

---

## Key Features & Rules

- **Status Lifecycle**: `Open` → `Assigned` → `Awaiting verification` → `Closed` (or back to `Open` if still broken).
- **Honk Level** (priority score, with breakdown shown per complaint):
  ```
  honk_level = (severity × 10) + (supporters × 5) + (reopens × 15) + days_open
  ```
- **Server-Side Enforcement**: Duplicate radius (`50 m`), verification radius (`100 m`), status transitions, photo validation (JPEG/PNG ≤ 5 MB), and `ADMIN_KEY` header checks are enforced on the server.
- **Multi-Language Support (India)**: Instant UI translation across **English**, **Hindi**, **Marathi**, **Tamil**, **Telugu**, **Kannada**, and **Bengali**.
- **AI Description Helper**: Optional **AI Write** button (`POST /api/ai/describe`) powered by Gemini (`gemini-3.5-flash-lite`) via server-side `GEMINI_API_KEY`.

---

## Tech Stack

| Layer | Technology | Role |
| --- | --- | --- |
| Backend | Python + FastAPI | API routes, business rules, static file serving |
| Frontend | HTML, CSS, JavaScript | Citizen and admin views (no build step) |
| Map | Leaflet + OpenStreetMap | Pins and location picking |
| Database | SQLite | Complaints, supporters, and event timeline |
| AI | Gemini API (`gemini-3.5-flash-lite`) | Optional citizen description writer |
| Auth | `ADMIN_KEY` env var | Protects admin actions |

---

## Quickstart

```powershell
pip install -r requirements.txt
python -m uvicorn main:app --reload
```

- Citizen view: `http://127.0.0.1:8000`
- Admin queue: `http://127.0.0.1:8000/admin` (default dev key: `patchgoose-demo`, override with `ADMIN_KEY`)
- Optional AI helper: add `GEMINI_API_KEY=your_key` to a `.env` file in the project root.

Run tests:

```powershell
python -m pytest -v
```

---

## Project Structure

- `main.py` — FastAPI routes, request validation, AI endpoint, and static file serving
- `db.py` — SQLite schema, queries (`complaints`, `supporters`, `events`), and sample data seeding
- `rules.py` — Distance calculations, duplicate checks, honk level, validation, and status transitions
- `static/` — `index.html`, `admin.html`, `styles.css`, `app.js`, `admin.js`, `i18n.js`
- `tests/` — Unit and end-to-end API tests (`test_rules.py`)
- `uploads/` — Stored before/after photos (git-ignored)
- `context/` — Project overview, architecture, UI context, coding standards, and progress tracker

---

## License

Licensed under the [MIT License](LICENSE).
