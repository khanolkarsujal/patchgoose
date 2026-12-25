from __future__ import annotations

import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from typing import Any, Iterator

from rules import compute_honk_breakdown

DEFAULT_DB_PATH = os.environ.get("PATCHGOOSE_DB", "patchgoose.db")


@contextmanager
def get_conn(db_path: str | None = None) -> Iterator[sqlite3.Connection]:
    path = db_path or os.environ.get("PATCHGOOSE_DB", DEFAULT_DB_PATH)
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def init_db(db_path: str | None = None) -> None:
    with get_conn(db_path) as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS complaints (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                category TEXT NOT NULL,
                severity INTEGER NOT NULL,
                description TEXT NOT NULL,
                lat REAL NOT NULL,
                lng REAL NOT NULL,
                status TEXT NOT NULL DEFAULT 'Open',
                assignee TEXT,
                before_photo TEXT,
                after_photo TEXT,
                reopen_count INTEGER NOT NULL DEFAULT 0,
                is_sample INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS supporters (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                complaint_id INTEGER NOT NULL,
                browser_id TEXT NOT NULL,
                created_at TEXT NOT NULL,
                UNIQUE(complaint_id, browser_id),
                FOREIGN KEY (complaint_id) REFERENCES complaints(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                complaint_id INTEGER NOT NULL,
                action TEXT NOT NULL,
                detail TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                FOREIGN KEY (complaint_id) REFERENCES complaints(id) ON DELETE CASCADE
            );
            """
        )


def _enrich_complaint(conn: sqlite3.Connection, row: sqlite3.Row) -> dict[str, Any]:
    item = dict(row)
    supporter_row = conn.execute(
        "SELECT COUNT(*) AS cnt FROM supporters WHERE complaint_id = ?",
        (item["id"],),
    ).fetchone()
    supporter_count = int(supporter_row["cnt"]) if supporter_row else 0

    honk = compute_honk_breakdown(
        severity=int(item["severity"]),
        supporters=supporter_count,
        reopens=int(item["reopen_count"]),
        created_at=str(item["created_at"]),
    )

    events_rows = conn.execute(
        "SELECT action, detail, created_at FROM events WHERE complaint_id = ? ORDER BY id ASC",
        (item["id"],),
    ).fetchall()

    item["supporters"] = supporter_count
    item["honk_level"] = honk["total"]
    item["honk_breakdown"] = honk
    item["is_sample"] = bool(item["is_sample"])
    item["events"] = [dict(ev) for ev in events_rows]
    return item


def list_complaints(
    status: str | None = None,
    sort_by_honk: bool = False,
    db_path: str | None = None,
) -> list[dict[str, Any]]:
    with get_conn(db_path) as conn:
        if status:
            rows = conn.execute(
                "SELECT * FROM complaints WHERE status = ? ORDER BY id DESC",
                (status,),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM complaints ORDER BY id DESC"
            ).fetchall()
        items = [_enrich_complaint(conn, row) for row in rows]

    if sort_by_honk:
        items.sort(key=lambda c: c["honk_level"], reverse=True)
    return items


def get_complaint(
    complaint_id: int, db_path: str | None = None
) -> dict[str, Any] | None:
    with get_conn(db_path) as conn:
        row = conn.execute(
            "SELECT * FROM complaints WHERE id = ?",
            (complaint_id,),
        ).fetchone()
        if row is None:
            return None
        return _enrich_complaint(conn, row)


def create_complaint(
    *,
    category: str,
    severity: int,
    description: str,
    lat: float,
    lng: float,
    before_photo: str | None,
    is_sample: bool = False,
    created_at: str | None = None,
    db_path: str | None = None,
) -> dict[str, Any]:
    now_iso = created_at or datetime.now(timezone.utc).isoformat()
    with get_conn(db_path) as conn:
        cursor = conn.execute(
            """
            INSERT INTO complaints (
                category, severity, description, lat, lng,
                status, before_photo, reopen_count, is_sample, created_at
            ) VALUES (?, ?, ?, ?, ?, 'Open', ?, 0, ?, ?)
            """,
            (
                category,
                severity,
                description,
                lat,
                lng,
                before_photo,
                1 if is_sample else 0,
                now_iso,
            ),
        )
        complaint_id = int(cursor.lastrowid)
        conn.execute(
            "INSERT INTO events (complaint_id, action, detail, created_at) VALUES (?, ?, ?, ?)",
            (complaint_id, "Reported", f"Severity {severity}/5", now_iso),
        )
        row = conn.execute(
            "SELECT * FROM complaints WHERE id = ?", (complaint_id,)
        ).fetchone()
        assert row is not None
        return _enrich_complaint(conn, row)


def add_supporter(
    complaint_id: int, browser_id: str, db_path: str | None = None
) -> tuple[bool, dict[str, Any] | None]:
    now_iso = datetime.now(timezone.utc).isoformat()
    with get_conn(db_path) as conn:
        existing = conn.execute(
            "SELECT id, status FROM complaints WHERE id = ?", (complaint_id,)
        ).fetchone()
        if existing is None:
            return False, None
        try:
            conn.execute(
                "INSERT INTO supporters (complaint_id, browser_id, created_at) VALUES (?, ?, ?)",
                (complaint_id, browser_id, now_iso),
            )
            conn.execute(
                "INSERT INTO events (complaint_id, action, detail, created_at) VALUES (?, ?, ?, ?)",
                (complaint_id, "Supported", "Citizen added support", now_iso),
            )
            added = True
        except sqlite3.IntegrityError:
            added = False

        row = conn.execute(
            "SELECT * FROM complaints WHERE id = ?", (complaint_id,)
        ).fetchone()
        assert row is not None
        return added, _enrich_complaint(conn, row)


def assign_complaint(
    complaint_id: int,
    assignee: str,
    after_photo: str | None = None,
    db_path: str | None = None,
) -> dict[str, Any] | None:
    now_iso = datetime.now(timezone.utc).isoformat()
    new_status = "Awaiting verification" if after_photo else "Assigned"
    with get_conn(db_path) as conn:
        row = conn.execute(
            "SELECT * FROM complaints WHERE id = ?", (complaint_id,)
        ).fetchone()
        if row is None:
            return None

        if after_photo:
            conn.execute(
                "UPDATE complaints SET assignee = ?, after_photo = ?, status = ? WHERE id = ?",
                (assignee, after_photo, new_status, complaint_id),
            )
            conn.execute(
                "INSERT INTO events (complaint_id, action, detail, created_at) VALUES (?, ?, ?, ?)",
                (
                    complaint_id,
                    "Awaiting verification",
                    f"Assigned to {assignee}; after photo uploaded",
                    now_iso,
                ),
            )
        else:
            conn.execute(
                "UPDATE complaints SET assignee = ?, status = ? WHERE id = ?",
                (assignee, new_status, complaint_id),
            )
            conn.execute(
                "INSERT INTO events (complaint_id, action, detail, created_at) VALUES (?, ?, ?, ?)",
                (complaint_id, "Assigned", f"Assigned to {assignee}", now_iso),
            )

        updated = conn.execute(
            "SELECT * FROM complaints WHERE id = ?", (complaint_id,)
        ).fetchone()
        assert updated is not None
        return _enrich_complaint(conn, updated)


def upload_after_photo(
    complaint_id: int, after_photo: str, db_path: str | None = None
) -> dict[str, Any] | None:
    now_iso = datetime.now(timezone.utc).isoformat()
    with get_conn(db_path) as conn:
        row = conn.execute(
            "SELECT * FROM complaints WHERE id = ?", (complaint_id,)
        ).fetchone()
        if row is None:
            return None
        conn.execute(
            "UPDATE complaints SET after_photo = ?, status = 'Awaiting verification' WHERE id = ?",
            (after_photo, complaint_id),
        )
        conn.execute(
            "INSERT INTO events (complaint_id, action, detail, created_at) VALUES (?, ?, ?, ?)",
            (
                complaint_id,
                "Awaiting verification",
                "After photo uploaded for on-site verification",
                now_iso,
            ),
        )
        updated = conn.execute(
            "SELECT * FROM complaints WHERE id = ?", (complaint_id,)
        ).fetchone()
        assert updated is not None
        return _enrich_complaint(conn, updated)


def record_verification(
    complaint_id: int,
    verdict: str,
    distance_m: float,
    db_path: str | None = None,
) -> dict[str, Any] | None:
    now_iso = datetime.now(timezone.utc).isoformat()
    with get_conn(db_path) as conn:
        row = conn.execute(
            "SELECT * FROM complaints WHERE id = ?", (complaint_id,)
        ).fetchone()
        if row is None:
            return None

        if verdict == "fixed":
            conn.execute(
                "UPDATE complaints SET status = 'Closed' WHERE id = ?",
                (complaint_id,),
            )
            conn.execute(
                "INSERT INTO events (complaint_id, action, detail, created_at) VALUES (?, ?, ?, ?)",
                (
                    complaint_id,
                    "Closed",
                    f"Verified fixed on-site ({distance_m} m away)",
                    now_iso,
                ),
            )
        else:
            conn.execute(
                "UPDATE complaints SET status = 'Open', reopen_count = reopen_count + 1 WHERE id = ?",
                (complaint_id,),
            )
            conn.execute(
                "INSERT INTO events (complaint_id, action, detail, created_at) VALUES (?, ?, ?, ?)",
                (
                    complaint_id,
                    "Reopened",
                    f"Marked still broken on-site ({distance_m} m away)",
                    now_iso,
                ),
            )

        updated = conn.execute(
            "SELECT * FROM complaints WHERE id = ?", (complaint_id,)
        ).fetchone()
        assert updated is not None
        return _enrich_complaint(conn, updated)


def seed_sample_data(db_path: str | None = None) -> None:
    with get_conn(db_path) as conn:
        count_row = conn.execute("SELECT COUNT(*) AS cnt FROM complaints").fetchone()
        if count_row and int(count_row["cnt"]) > 0:
            return

    now = datetime.now(timezone.utc)
    samples = [
        {
            "category": "potholes",
            "severity": 4,
            "description": "Deep pothole near the main bus stop causing water splash and traffic slowdowns.",
            "lat": 18.5204,
            "lng": 73.8567,
            "created_at": (now - timedelta(days=3)).isoformat(),
        },
        {
            "category": "garbage",
            "severity": 3,
            "description": "Overflowing waste bin beside the corner market.",
            "lat": 18.5221,
            "lng": 73.8589,
            "created_at": (now - timedelta(days=2)).isoformat(),
        },
        {
            "category": "broken_streetlights",
            "severity": 5,
            "description": "Two consecutive streetlights out on the pedestrian crossing.",
            "lat": 18.5189,
            "lng": 73.8542,
            "created_at": (now - timedelta(days=5)).isoformat(),
        },
    ]

    for s in samples:
        created = create_complaint(
            category=s["category"],
            severity=s["severity"],
            description=s["description"],
            lat=s["lat"],
            lng=s["lng"],
            before_photo=None,
            is_sample=True,
            created_at=s["created_at"],
            db_path=db_path,
        )
        if s["category"] == "broken_streetlights":
            assign_complaint(
                created["id"],
                assignee="Electrical Dept",
                after_photo=None,
                db_path=db_path,
            )
