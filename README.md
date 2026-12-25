# Patchgoose

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Python](https://img.shields.io/badge/Python-3.11%2B-3776AB.svg)](https://www.python.org/)
[![FastAPI](https://img.shields.io/badge/FastAPI-0.115%2B-009688.svg)](https://fastapi.tiangolo.com/)

**Location-verified civic issue tracking.** A complaint cannot be marked resolved when an official closes a ticket—it only closes when someone physically on-site confirms the fix.

Built for **VishwaNova 2.0**.

---

## Core Workflow

1. **Report** — Citizens submit a photo (JPEG/PNG ≤ 5 MB), category (including custom `Other` entries), severity (`1–5`), description (with optional Gemini **AI Write**), and map pin.
2. **Deduplicate** — Before creating a new ticket, the server checks for open reports of the same category within **50 m** and offers **Support existing** instead.
3. **Triage & Remediate** — Admins view the queue sorted by **Honk Level**, assign a department/crew, and upload an "after" photo, transitioning the ticket to `Awaiting verification`.
4. **Verify On-Site** — Anyone within **100 m** compares the before/after photos and submits **Fixed** (transitions to `Closed`) or **Still broken** (reopens to `Open` and adds `+15` to the Honk Level).

### Status Lifecycle & Priority Scoring

```text
Open ──(assign + after photo)──▶ Awaiting verification ──(on-site "Fixed" ≤100 m)──▶ Closed
 ▲                                        │
 └──────(on-site "Still broken" ≤100 m)───┘  (+15 Honk Level)
```

$$\text{Honk Level} = (\text{severity} \times 10) + (\text{supporters} \times 5) + (\text{reopens} \times 15) + \text{days open}$$

---

## Features

- **Server-Enforced Invariants**: 50 m duplicate radius, 100 m verification radius, valid state transitions, and `X-Admin-Key` authentication are validated server-side in [`rules.py`](rules.py) and [`main.py`](main.py).
- **Multi-Language UI (India)**: Client-side localization across **English**, **Hindi**, **Marathi**, **Tamil**, **Telugu**, **Kannada**, and **Bengali** ([`static/i18n.js`](static/i18n.js)).
- **AI Description Assistant**: Optional `POST /api/ai/describe` endpoint using `gemini-3.5-flash-lite` to draft or refine citizen descriptions in the active language.
- **Zero-Build Frontend**: Plain HTML, CSS, and vanilla JavaScript with Leaflet + OpenStreetMap and SQLite persistence.

---

## Getting Started

### Prerequisites

- Python 3.11+

### Installation & Run

```powershell
git clone https://github.com/khanolkarsujal/patchgoose.git
cd patchgoose
pip install -r requirements.txt
python -m uvicorn main:app --reload
```

- **Citizen Portal**: `http://127.0.0.1:8000`
- **Admin Queue**: `http://127.0.0.1:8000/admin`

### Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `ADMIN_KEY` | `patchgoose-demo` | Required in `X-Admin-Key` header for admin endpoints |
| `GEMINI_API_KEY` | *(unset)* | Optional key (or in `.env`) to enable the **AI Write** button |
| `PATCHGOOSE_DB` | `patchgoose.db` | SQLite database file path |

---

## API Overview

All endpoints return `{ "ok": true, "data": ... }` on success or `{ "ok": false, "error": "..." }` on failure.

| Method | Endpoint | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/complaints` | Public | List complaints (filter by `status`, sort by `honk`) |
| `GET` | `/api/complaints/nearby-duplicate` | Public | Check open same-category reports within 50 m |
| `POST` | `/api/complaints` | Public | Create a complaint with optional before photo |
| `POST` | `/api/complaints/{id}/support` | Public | Add browser-unique support (`+5` Honk Level) |
| `POST` | `/api/complaints/{id}/verify` | Public | On-site `fixed` / `still_broken` check (≤ 100 m) |
| `POST` | `/api/ai/describe` | Public | Generate localized description via Gemini API |
| `GET` | `/api/admin/complaints` | `X-Admin-Key` | List queue sorted by Honk Level |
| `POST` | `/api/admin/complaints/{id}/assign` | `X-Admin-Key` | Assign owner and optionally upload after photo |

---

## Testing

```powershell
python -m pytest -v
```

Covers input validation, Honk Level breakdown, 50 m duplicate matching, 100 m verification enforcement, and the full end-to-end report → reopen → close lifecycle in [`tests/test_rules.py`](tests/test_rules.py).

---

## Project Structure

```text
patchgoose/
├── main.py              # FastAPI app, routes, photo handling, AI endpoint
├── db.py                # SQLite schema, parameterized queries, sample seeding
├── rules.py             # Domain validation, Haversine distance, scoring, transitions
├── static/              # Frontend (index.html, admin.html, styles.css, app.js, admin.js, i18n.js)
├── tests/               # Pytest unit and integration tests
├── context/             # Architecture, UI spec, coding standards, and progress tracker
├── requirements.txt
└── LICENSE
```

---

## License

Distributed under the [MIT License](LICENSE).
