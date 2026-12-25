from __future__ import annotations

import json
import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from typing import Any, Iterator

from rules import compute_honk_breakdown

DEFAULT_DB_PATH = os.environ.get("PATCHGOOSE_DB", "patchgoose.db")

ALLOWED_ROLES: tuple[str, ...] = (
    "Citizen",
    "Department Officer",
    "Municipal Corporation Admin",
    "Field Verifier",
    "Super Admin",
    # Backward-compatible aliases accepted during lookups/migrations
    "Department Admin",
    "Verifier",
)

STAFF_ROLES: tuple[str, ...] = (
    "Department Officer",
    "Municipal Corporation Admin",
    "Field Verifier",
    "Super Admin",
    "Department Admin",
    "Verifier",
)

ADMIN_ROLES: tuple[str, ...] = (
    "Municipal Corporation Admin",
    "Super Admin",
)

OFFICER_ROLES: tuple[str, ...] = (
    "Department Officer",
    "Department Admin",
)

VERIFIER_ROLES: tuple[str, ...] = (
    "Field Verifier",
    "Verifier",
)

ALLOWED_SORT_FIELDS: dict[str, str] = {
    "newest": "c.id DESC",
    "oldest": "c.id ASC",
    "severity": "c.severity DESC, c.id DESC",
}


@contextmanager
def get_conn(db_path: str | None = None) -> Iterator[sqlite3.Connection]:
    path = db_path or os.environ.get("PATCHGOOSE_DB", DEFAULT_DB_PATH)
    conn = sqlite3.connect(path, timeout=15.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def _ensure_column(
    conn: sqlite3.Connection, table: str, column: str, definition: str
) -> None:
    cols = {
        str(r["name"])
        for r in conn.execute(f"PRAGMA table_info({table})").fetchall()
    }
    if column not in cols:
        conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition}")


def init_db(db_path: str | None = None) -> None:
    with get_conn(db_path) as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS departments (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL UNIQUE,
                description TEXT NOT NULL DEFAULT '',
                is_active INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT NOT NULL UNIQUE,
                full_name TEXT NOT NULL DEFAULT '',
                email TEXT NOT NULL DEFAULT '',
                password_hash TEXT NOT NULL,
                role TEXT NOT NULL,
                department_id INTEGER,
                is_active INTEGER NOT NULL DEFAULT 1,
                failed_attempts INTEGER NOT NULL DEFAULT 0,
                locked_until TEXT,
                created_at TEXT NOT NULL,
                FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE SET NULL
            );

            CREATE TABLE IF NOT EXISTS sessions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                token_hash TEXT NOT NULL UNIQUE,
                user_id INTEGER NOT NULL,
                expires_at TEXT NOT NULL,
                ip_hash TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS complaints (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                title TEXT NOT NULL DEFAULT '',
                category TEXT NOT NULL,
                severity INTEGER NOT NULL,
                description TEXT NOT NULL,
                lat REAL NOT NULL,
                lng REAL NOT NULL,
                status TEXT NOT NULL DEFAULT 'Open',
                assignee TEXT,
                department_id INTEGER,
                created_by_user_id INTEGER,
                before_photo TEXT,
                before_video TEXT,
                after_photo TEXT,
                verify_evidence_photo TEXT,
                before_photo_phash TEXT,
                after_photo_phash TEXT,
                address_text TEXT,
                progress_note TEXT NOT NULL DEFAULT '',
                gov_note TEXT NOT NULL DEFAULT '',
                suspicious_flags TEXT NOT NULL DEFAULT '[]',
                reporter_browser_hash TEXT,
                reopen_count INTEGER NOT NULL DEFAULT 0,
                is_sample INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE SET NULL,
                FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE SET NULL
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

            CREATE TABLE IF NOT EXISTS notifications (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                complaint_id INTEGER,
                message TEXT NOT NULL,
                is_read INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
                FOREIGN KEY (complaint_id) REFERENCES complaints(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS audit_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                actor_id INTEGER,
                actor_username TEXT NOT NULL DEFAULT 'anonymous',
                actor_role TEXT NOT NULL DEFAULT 'Citizen',
                action TEXT NOT NULL,
                complaint_id INTEGER,
                old_status TEXT,
                new_status TEXT,
                detail TEXT NOT NULL DEFAULT '',
                ip_address TEXT NOT NULL DEFAULT '',
                timestamp TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS verification_attempts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                complaint_id INTEGER NOT NULL,
                actor_id INTEGER,
                browser_id_hash TEXT NOT NULL DEFAULT '',
                verdict TEXT NOT NULL,
                lat REAL NOT NULL,
                lng REAL NOT NULL,
                accuracy_m REAL,
                distance_m REAL,
                client_timestamp TEXT,
                server_timestamp TEXT NOT NULL,
                accepted INTEGER NOT NULL DEFAULT 0,
                flag_reason TEXT NOT NULL DEFAULT '',
                FOREIGN KEY (complaint_id) REFERENCES complaints(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS qr_tokens (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                complaint_id INTEGER NOT NULL,
                token_hash TEXT NOT NULL UNIQUE,
                expires_at TEXT NOT NULL,
                created_by INTEGER,
                created_at TEXT NOT NULL,
                FOREIGN KEY (complaint_id) REFERENCES complaints(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS city_notices (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                title TEXT NOT NULL DEFAULT '',
                message TEXT NOT NULL,
                is_active INTEGER NOT NULL DEFAULT 1,
                created_by INTEGER,
                created_at TEXT NOT NULL,
                FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
            );

            CREATE TABLE IF NOT EXISTS browser_cooldowns (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                browser_hash TEXT NOT NULL UNIQUE,
                reason TEXT NOT NULL DEFAULT '',
                expires_at TEXT NOT NULL,
                created_by INTEGER,
                created_at TEXT NOT NULL,
                FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
            );

            CREATE INDEX IF NOT EXISTS idx_complaints_status_cat
                ON complaints(status, category);
            CREATE INDEX IF NOT EXISTS idx_audit_logs_ts
                ON audit_logs(timestamp DESC);
            CREATE INDEX IF NOT EXISTS idx_verify_attempts_comp
                ON verification_attempts(complaint_id, server_timestamp DESC);
            CREATE INDEX IF NOT EXISTS idx_notifications_user
                ON notifications(user_id, is_read, id DESC);
            """
        )

        # Safe column upgrades for existing databases.
        _ensure_column(conn, "users", "full_name", "TEXT NOT NULL DEFAULT ''")
        _ensure_column(conn, "users", "email", "TEXT NOT NULL DEFAULT ''")

        _ensure_column(conn, "complaints", "title", "TEXT NOT NULL DEFAULT ''")
        _ensure_column(conn, "complaints", "department_id", "INTEGER")
        _ensure_column(conn, "complaints", "created_by_user_id", "INTEGER")
        _ensure_column(conn, "complaints", "verify_evidence_photo", "TEXT")
        _ensure_column(conn, "complaints", "before_video", "TEXT")
        _ensure_column(conn, "complaints", "before_photo_phash", "TEXT")
        _ensure_column(conn, "complaints", "after_photo_phash", "TEXT")
        _ensure_column(conn, "complaints", "address_text", "TEXT")
        _ensure_column(conn, "complaints", "progress_note", "TEXT NOT NULL DEFAULT ''")
        _ensure_column(conn, "complaints", "gov_note", "TEXT NOT NULL DEFAULT ''")
        _ensure_column(conn, "complaints", "suspicious_flags", "TEXT NOT NULL DEFAULT '[]'")
        _ensure_column(conn, "complaints", "reporter_browser_hash", "TEXT")


def _enrich_complaint(
    conn: sqlite3.Connection,
    row: sqlite3.Row,
    *,
    include_private: bool = False,
) -> dict[str, Any]:
    raw = dict(row)
    supporter_row = conn.execute(
        "SELECT COUNT(*) AS cnt FROM supporters WHERE complaint_id = ?",
        (raw["id"],),
    ).fetchone()
    supporter_count = int(supporter_row["cnt"]) if supporter_row else 0

    honk = compute_honk_breakdown(
        severity=int(raw["severity"]),
        supporters=supporter_count,
        reopens=int(raw["reopen_count"]),
        created_at=str(raw["created_at"]),
    )

    events_rows = conn.execute(
        "SELECT action, detail, created_at FROM events WHERE complaint_id = ? ORDER BY id ASC",
        (raw["id"],),
    ).fetchall()

    dept_name = raw.get("department_name")
    if dept_name is None and raw.get("department_id"):
        drow = conn.execute(
            "SELECT name FROM departments WHERE id = ?",
            (raw["department_id"],),
        ).fetchone()
        dept_name = drow["name"] if drow else None

    public_item: dict[str, Any] = {
        "id": raw["id"],
        "title": raw.get("title") or "",
        "category": raw["category"],
        "severity": raw["severity"],
        "description": raw["description"],
        "lat": raw["lat"],
        "lng": raw["lng"],
        "address_text": raw.get("address_text"),
        "status": raw["status"],
        "assignee": raw.get("assignee"),
        "department_id": raw.get("department_id"),
        "department_name": dept_name,
        "progress_note": raw.get("progress_note") or "",
        "gov_note": raw.get("gov_note") or "",
        "before_photo": raw.get("before_photo"),
        "before_video": raw.get("before_video"),
        "after_photo": raw.get("after_photo"),
        "verify_evidence_photo": raw.get("verify_evidence_photo"),
        "reopen_count": raw["reopen_count"],
        "is_sample": bool(raw["is_sample"]),
        "created_at": raw["created_at"],
        "created_by_user_id": raw.get("created_by_user_id"),
        "supporters": supporter_count,
        "honk_level": honk["total"],
        "honk_breakdown": honk,
        "events": [dict(ev) for ev in events_rows],
    }

    if include_private:
        try:
            flags = json.loads(raw.get("suspicious_flags") or "[]")
        except json.JSONDecodeError:
            flags = []
        public_item["suspicious_flags"] = flags
        public_item["before_photo_phash"] = raw.get("before_photo_phash")
        public_item["after_photo_phash"] = raw.get("after_photo_phash")
        attempts = conn.execute(
            """
            SELECT id, verdict, accuracy_m, distance_m, accepted, flag_reason, server_timestamp
            FROM verification_attempts
            WHERE complaint_id = ?
            ORDER BY id DESC
            LIMIT 10
            """,
            (raw["id"],),
        ).fetchall()
        public_item["verification_attempts"] = [dict(a) for a in attempts]

    return public_item


def list_complaints(
    status: str | None = None,
    category: str | None = None,
    severity: int | None = None,
    sort_by: str = "newest",
    sort_by_honk: bool = False,
    department_id: int | None = None,
    created_by_user_id: int | None = None,
    include_private: bool = False,
    db_path: str | None = None,
) -> list[dict[str, Any]]:
    order_sql = ALLOWED_SORT_FIELDS.get(sort_by, ALLOWED_SORT_FIELDS["newest"])
    clauses: list[str] = []
    params: list[Any] = []
    if status:
        clauses.append("c.status = ?")
        params.append(status)
    if not include_private:
        clauses.append("c.status != 'Rejected'")
    if category:
        clauses.append("c.category = ?")
        params.append(category)
    if severity is not None:
        clauses.append("c.severity = ?")
        params.append(severity)
    if department_id is not None:
        clauses.append("c.department_id = ?")
        params.append(department_id)
    if created_by_user_id is not None:
        clauses.append("c.created_by_user_id = ?")
        params.append(created_by_user_id)

    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    query = f"""
        SELECT c.*, d.name AS department_name
        FROM complaints c
        LEFT JOIN departments d ON d.id = c.department_id
        {where_sql}
        ORDER BY {order_sql}
    """

    with get_conn(db_path) as conn:
        rows = conn.execute(query, tuple(params)).fetchall()
        items = [
            _enrich_complaint(conn, row, include_private=include_private)
            for row in rows
        ]

    if sort_by_honk or sort_by == "honk":
        items.sort(key=lambda c: c["honk_level"], reverse=True)
    return items


def get_complaint(
    complaint_id: int,
    include_private: bool = False,
    db_path: str | None = None,
) -> dict[str, Any] | None:
    with get_conn(db_path) as conn:
        row = conn.execute(
            """
            SELECT c.*, d.name AS department_name
            FROM complaints c
            LEFT JOIN departments d ON d.id = c.department_id
            WHERE c.id = ?
            """,
            (complaint_id,),
        ).fetchone()
        if row is None:
            return None
        return _enrich_complaint(conn, row, include_private=include_private)


def list_recent_complaints_for_anomaly(
    browser_hash: str | None = None,
    since_iso: str | None = None,
    db_path: str | None = None,
) -> tuple[list[dict[str, Any]], int]:
    with get_conn(db_path) as conn:
        rows = conn.execute(
            "SELECT id, category, description, lat, lng, status, before_photo_phash FROM complaints"
        ).fetchall()
        existing = [dict(r) for r in rows]
        recent_count = 0
        if browser_hash and since_iso:
            crow = conn.execute(
                """
                SELECT COUNT(*) AS cnt FROM complaints
                WHERE reporter_browser_hash = ? AND created_at >= ?
                """,
                (browser_hash, since_iso),
            ).fetchone()
            recent_count = int(crow["cnt"]) if crow else 0
    return existing, recent_count


def _notify_complaint_owner(
    conn: sqlite3.Connection,
    complaint_id: int,
    message: str,
    now_iso: str,
) -> None:
    row = conn.execute(
        "SELECT created_by_user_id FROM complaints WHERE id = ?",
        (complaint_id,),
    ).fetchone()
    if row and row["created_by_user_id"]:
        conn.execute(
            """
            INSERT INTO notifications (user_id, complaint_id, message, is_read, created_at)
            VALUES (?, ?, ?, 0, ?)
            """,
            (int(row["created_by_user_id"]), complaint_id, message, now_iso),
        )


def create_complaint(
    *,
    title: str = "",
    category: str,
    severity: int,
    description: str,
    lat: float,
    lng: float,
    before_photo: str | None,
    before_video: str | None = None,
    before_photo_phash: str | None = None,
    address_text: str | None = None,
    suspicious_flags: list[str] | None = None,
    reporter_browser_hash: str | None = None,
    created_by_user_id: int | None = None,
    is_sample: bool = False,
    created_at: str | None = None,
    db_path: str | None = None,
) -> dict[str, Any]:
    now_iso = created_at or datetime.now(timezone.utc).isoformat()
    flags_json = json.dumps(suspicious_flags or [])
    clean_title = title.strip() or description.strip()[:80]
    with get_conn(db_path) as conn:
        cursor = conn.execute(
            """
            INSERT INTO complaints (
                title, category, severity, description, lat, lng, address_text,
                status, before_photo, before_video, before_photo_phash, suspicious_flags,
                reporter_browser_hash, created_by_user_id, reopen_count, is_sample, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 'Open', ?, ?, ?, ?, ?, ?, 0, ?, ?)
            """,
            (
                clean_title,
                category,
                severity,
                description,
                lat,
                lng,
                address_text,
                before_photo,
                before_video,
                before_photo_phash,
                flags_json,
                reporter_browser_hash,
                created_by_user_id,
                1 if is_sample else 0,
                now_iso,
            ),
        )
        complaint_id = int(cursor.lastrowid)
        conn.execute(
            "INSERT INTO events (complaint_id, action, detail, created_at) VALUES (?, ?, ?, ?)",
            (complaint_id, "Reported", f"Severity {severity}/5", now_iso),
        )
        if created_by_user_id:
            _notify_complaint_owner(
                conn,
                complaint_id,
                f"Complaint #{complaint_id} submitted and queued for review.",
                now_iso,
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
    department_id: int | None = None,
    progress_note: str = "",
    gov_note: str = "",
    after_photo: str | None = None,
    after_photo_phash: str | None = None,
    db_path: str | None = None,
) -> dict[str, Any] | None:
    now_iso = datetime.now(timezone.utc).isoformat()
    clean_progress = progress_note.strip()
    clean_gov = gov_note.strip()
    with get_conn(db_path) as conn:
        row = conn.execute(
            "SELECT * FROM complaints WHERE id = ?", (complaint_id,)
        ).fetchone()
        if row is None:
            return None

        conn.execute(
            """
            UPDATE complaints
            SET assignee = ?,
                department_id = COALESCE(?, department_id),
                progress_note = CASE WHEN ? != '' THEN ? ELSE progress_note END,
                gov_note = CASE WHEN ? != '' THEN ? ELSE gov_note END,
                status = 'Assigned'
            WHERE id = ?
            """,
            (
                assignee,
                department_id,
                clean_progress,
                clean_progress,
                clean_gov,
                clean_gov,
                complaint_id,
            ),
        )
        detail = f"Assigned to {assignee}"
        note_for_detail = clean_gov or clean_progress
        if note_for_detail:
            detail += f" — {note_for_detail}"
        conn.execute(
            "INSERT INTO events (complaint_id, action, detail, created_at) VALUES (?, ?, ?, ?)",
            (complaint_id, "Assigned", detail, now_iso),
        )
        _notify_complaint_owner(
            conn,
            complaint_id,
            f"Complaint #{complaint_id} assigned to {assignee}.",
            now_iso,
        )

        if after_photo:
            conn.execute(
                """
                UPDATE complaints
                SET after_photo = ?,
                    after_photo_phash = COALESCE(?, after_photo_phash),
                    status = 'Awaiting verification'
                WHERE id = ?
                """,
                (after_photo, after_photo_phash, complaint_id),
            )
            conn.execute(
                "INSERT INTO events (complaint_id, action, detail, created_at) VALUES (?, ?, ?, ?)",
                (
                    complaint_id,
                    "Awaiting verification",
                    f"Repair evidence uploaded by {assignee}",
                    now_iso,
                ),
            )
            _notify_complaint_owner(
                conn,
                complaint_id,
                f"Complaint #{complaint_id} repair photo uploaded — ready for on-site verification.",
                now_iso,
            )

        updated = conn.execute(
            "SELECT c.*, d.name AS department_name FROM complaints c LEFT JOIN departments d ON d.id = c.department_id WHERE c.id = ?",
            (complaint_id,),
        ).fetchone()
        assert updated is not None
        return _enrich_complaint(conn, updated, include_private=True)


def update_officer_progress(
    complaint_id: int,
    progress_note: str,
    after_photo: str | None = None,
    after_photo_phash: str | None = None,
    actor_name: str = "Department Officer",
    db_path: str | None = None,
) -> dict[str, Any] | None:
    now_iso = datetime.now(timezone.utc).isoformat()
    clean_note = progress_note.strip()
    with get_conn(db_path) as conn:
        row = conn.execute(
            "SELECT * FROM complaints WHERE id = ?", (complaint_id,)
        ).fetchone()
        if row is None:
            return None

        if after_photo:
            conn.execute(
                """
                UPDATE complaints
                SET after_photo = ?,
                    after_photo_phash = COALESCE(?, after_photo_phash),
                    progress_note = CASE WHEN ? != '' THEN ? ELSE progress_note END,
                    status = 'Awaiting verification'
                WHERE id = ?
                """,
                (after_photo, after_photo_phash, clean_note, clean_note, complaint_id),
            )
            conn.execute(
                "INSERT INTO events (complaint_id, action, detail, created_at) VALUES (?, ?, ?, ?)",
                (
                    complaint_id,
                    "Awaiting verification",
                    f"{actor_name} uploaded repair evidence"
                    + (f": {clean_note}" if clean_note else ""),
                    now_iso,
                ),
            )
            _notify_complaint_owner(
                conn,
                complaint_id,
                f"Complaint #{complaint_id} is now Awaiting verification.",
                now_iso,
            )
        elif clean_note:
            conn.execute(
                "UPDATE complaints SET progress_note = ? WHERE id = ?",
                (clean_note, complaint_id),
            )
            conn.execute(
                "INSERT INTO events (complaint_id, action, detail, created_at) VALUES (?, ?, ?, ?)",
                (complaint_id, "Progress Update", f"{actor_name}: {clean_note}", now_iso),
            )

        updated = conn.execute(
            "SELECT c.*, d.name AS department_name FROM complaints c LEFT JOIN departments d ON d.id = c.department_id WHERE c.id = ?",
            (complaint_id,),
        ).fetchone()
        assert updated is not None
        return _enrich_complaint(conn, updated, include_private=True)


def upload_after_photo(
    complaint_id: int,
    after_photo: str,
    after_photo_phash: str | None = None,
    db_path: str | None = None,
) -> dict[str, Any] | None:
    return update_officer_progress(
        complaint_id,
        progress_note="",
        after_photo=after_photo,
        after_photo_phash=after_photo_phash,
        actor_name="Department",
        db_path=db_path,
    )


def log_verification_attempt(
    *,
    complaint_id: int,
    actor_id: int | None,
    browser_id_hash: str,
    verdict: str,
    lat: float,
    lng: float,
    accuracy_m: float | None,
    distance_m: float | None,
    client_timestamp: str | None,
    accepted: bool,
    flag_reason: str = "",
    db_path: str | None = None,
) -> None:
    now_iso = datetime.now(timezone.utc).isoformat()
    with get_conn(db_path) as conn:
        conn.execute(
            """
            INSERT INTO verification_attempts (
                complaint_id, actor_id, browser_id_hash, verdict, lat, lng,
                accuracy_m, distance_m, client_timestamp, server_timestamp,
                accepted, flag_reason
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                complaint_id,
                actor_id,
                browser_id_hash,
                verdict,
                lat,
                lng,
                accuracy_m,
                distance_m,
                client_timestamp,
                now_iso,
                1 if accepted else 0,
                flag_reason,
            ),
        )


def get_recent_verification_attempts(
    complaint_id: int,
    browser_id_hash: str = "",
    limit: int = 10,
    db_path: str | None = None,
) -> list[dict[str, Any]]:
    with get_conn(db_path) as conn:
        if browser_id_hash:
            rows = conn.execute(
                """
                SELECT * FROM verification_attempts
                WHERE complaint_id = ? OR browser_id_hash = ?
                ORDER BY id DESC LIMIT ?
                """,
                (complaint_id, browser_id_hash, limit),
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT * FROM verification_attempts
                WHERE complaint_id = ?
                ORDER BY id DESC LIMIT ?
                """,
                (complaint_id, limit),
            ).fetchall()
    return [dict(r) for r in rows]


def record_verification(
    complaint_id: int,
    verdict: str,
    distance_m: float,
    verifier_label: str = "on-site",
    evidence_photo: str | None = None,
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
                """
                UPDATE complaints
                SET status = 'Closed',
                    verify_evidence_photo = COALESCE(?, verify_evidence_photo)
                WHERE id = ?
                """,
                (evidence_photo, complaint_id),
            )
            conn.execute(
                "INSERT INTO events (complaint_id, action, detail, created_at) VALUES (?, ?, ?, ?)",
                (
                    complaint_id,
                    "Closed",
                    f"Verified fixed ({verifier_label}, {distance_m} m away)",
                    now_iso,
                ),
            )
            _notify_complaint_owner(
                conn,
                complaint_id,
                f"Complaint #{complaint_id} was verified Fixed and Closed.",
                now_iso,
            )
        else:
            conn.execute(
                """
                UPDATE complaints
                SET status = 'Open',
                    reopen_count = reopen_count + 1,
                    verify_evidence_photo = COALESCE(?, verify_evidence_photo)
                WHERE id = ?
                """,
                (evidence_photo, complaint_id),
            )
            conn.execute(
                "INSERT INTO events (complaint_id, action, detail, created_at) VALUES (?, ?, ?, ?)",
                (
                    complaint_id,
                    "Reopened",
                    f"Marked still broken ({verifier_label}, {distance_m} m away)",
                    now_iso,
                ),
            )
            _notify_complaint_owner(
                conn,
                complaint_id,
                f"Complaint #{complaint_id} was marked Still Broken and reopened.",
                now_iso,
            )

        updated = conn.execute(
            "SELECT c.*, d.name AS department_name FROM complaints c LEFT JOIN departments d ON d.id = c.department_id WHERE c.id = ?",
            (complaint_id,),
        ).fetchone()
        assert updated is not None
        return _enrich_complaint(conn, updated)


# --- Notifications ---


def list_user_notifications(
    user_id: int, limit: int = 50, db_path: str | None = None
) -> list[dict[str, Any]]:
    with get_conn(db_path) as conn:
        rows = conn.execute(
            """
            SELECT * FROM notifications
            WHERE user_id = ?
            ORDER BY id DESC LIMIT ?
            """,
            (user_id, max(1, min(limit, 100))),
        ).fetchall()
    return [{**dict(r), "is_read": bool(r["is_read"])} for r in rows]


def mark_notifications_read(user_id: int, db_path: str | None = None) -> None:
    with get_conn(db_path) as conn:
        conn.execute("UPDATE notifications SET is_read = 1 WHERE user_id = ?", (user_id,))


# --- QR Verification Tokens ---


def create_qr_token(
    complaint_id: int,
    token_hash: str,
    expires_at: str,
    created_by: int | None,
    db_path: str | None = None,
) -> None:
    now_iso = datetime.now(timezone.utc).isoformat()
    with get_conn(db_path) as conn:
        conn.execute(
            """
            INSERT INTO qr_tokens (complaint_id, token_hash, expires_at, created_by, created_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (complaint_id, token_hash, expires_at, created_by, now_iso),
        )


def verify_qr_token(
    complaint_id: int, token_hash: str, db_path: str | None = None
) -> bool:
    now_iso = datetime.now(timezone.utc).isoformat()
    with get_conn(db_path) as conn:
        row = conn.execute(
            """
            SELECT id FROM qr_tokens
            WHERE complaint_id = ? AND token_hash = ? AND expires_at >= ?
            """,
            (complaint_id, token_hash, now_iso),
        ).fetchone()
    return row is not None


# --- Departments & Users ---


def list_departments(
    active_only: bool = False, db_path: str | None = None
) -> list[dict[str, Any]]:
    with get_conn(db_path) as conn:
        if active_only:
            rows = conn.execute(
                "SELECT * FROM departments WHERE is_active = 1 ORDER BY id ASC"
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM departments ORDER BY id ASC"
            ).fetchall()
    return [{**dict(r), "is_active": bool(r["is_active"])} for r in rows]


def create_department(
    name: str, description: str = "", db_path: str | None = None
) -> dict[str, Any]:
    now_iso = datetime.now(timezone.utc).isoformat()
    with get_conn(db_path) as conn:
        cursor = conn.execute(
            "INSERT INTO departments (name, description, is_active, created_at) VALUES (?, ?, 1, ?)",
            (name.strip(), description.strip(), now_iso),
        )
        row = conn.execute(
            "SELECT * FROM departments WHERE id = ?", (int(cursor.lastrowid),)
        ).fetchone()
        assert row is not None
        return {**dict(row), "is_active": bool(row["is_active"])}


def get_department(dept_id: int, db_path: str | None = None) -> dict[str, Any] | None:
    with get_conn(db_path) as conn:
        row = conn.execute(
            "SELECT * FROM departments WHERE id = ?", (dept_id,)
        ).fetchone()
        if row is None:
            return None
        return {**dict(row), "is_active": bool(row["is_active"])}


def get_user_by_username(
    username: str, db_path: str | None = None
) -> dict[str, Any] | None:
    with get_conn(db_path) as conn:
        row = conn.execute(
            """
            SELECT u.*, d.name AS department_name
            FROM users u
            LEFT JOIN departments d ON d.id = u.department_id
            WHERE lower(u.username) = lower(?)
            """,
            (username.strip(),),
        ).fetchone()
        if row is None:
            return None
        data = dict(row)
        data["is_active"] = bool(data["is_active"])
        return data


def get_user_by_id(user_id: int, db_path: str | None = None) -> dict[str, Any] | None:
    with get_conn(db_path) as conn:
        row = conn.execute(
            """
            SELECT u.id, u.username, u.full_name, u.email, u.role, u.department_id,
                   u.is_active, u.failed_attempts, u.locked_until, u.created_at,
                   d.name AS department_name
            FROM users u
            LEFT JOIN departments d ON d.id = u.department_id
            WHERE u.id = ?
            """,
            (user_id,),
        ).fetchone()
        if row is None:
            return None
        data = dict(row)
        data["is_active"] = bool(data["is_active"])
        return data


def list_users(db_path: str | None = None) -> list[dict[str, Any]]:
    with get_conn(db_path) as conn:
        rows = conn.execute(
            """
            SELECT u.id, u.username, u.full_name, u.email, u.role, u.department_id,
                   u.is_active, u.failed_attempts, u.locked_until, u.created_at,
                   d.name AS department_name
            FROM users u
            LEFT JOIN departments d ON d.id = u.department_id
            ORDER BY u.id ASC
            """
        ).fetchall()
    return [{**dict(r), "is_active": bool(r["is_active"])} for r in rows]


def create_user(
    *,
    username: str,
    password_hash: str,
    role: str,
    full_name: str = "",
    email: str = "",
    department_id: int | None = None,
    db_path: str | None = None,
) -> dict[str, Any]:
    if role not in ALLOWED_ROLES:
        raise ValueError(f"Invalid role '{role}'.")
    now_iso = datetime.now(timezone.utc).isoformat()
    with get_conn(db_path) as conn:
        cursor = conn.execute(
            """
            INSERT INTO users (username, full_name, email, password_hash, role, department_id, is_active, created_at)
            VALUES (?, ?, ?, ?, ?, ?, 1, ?)
            """,
            (username.strip(), full_name.strip(), email.strip(), password_hash, role, department_id, now_iso),
        )
        user_id = int(cursor.lastrowid)
    user = get_user_by_id(user_id, db_path=db_path)
    assert user is not None
    return user


def update_user_password(
    user_id: int, new_password_hash: str, db_path: str | None = None
) -> None:
    with get_conn(db_path) as conn:
        conn.execute(
            "UPDATE users SET password_hash = ?, failed_attempts = 0, locked_until = NULL WHERE id = ?",
            (new_password_hash, user_id),
        )


def update_user_role_or_status(
    user_id: int,
    *,
    role: str | None = None,
    department_id: int | None = None,
    is_active: bool | None = None,
    db_path: str | None = None,
) -> dict[str, Any] | None:
    if role is not None and role not in ALLOWED_ROLES:
        raise ValueError(f"Invalid role '{role}'.")
    with get_conn(db_path) as conn:
        existing = conn.execute("SELECT id FROM users WHERE id = ?", (user_id,)).fetchone()
        if existing is None:
            return None
        if role is not None:
            conn.execute("UPDATE users SET role = ? WHERE id = ?", (role, user_id))
        if department_id is not None:
            conn.execute("UPDATE users SET department_id = ? WHERE id = ?", (department_id, user_id))
        if is_active is not None:
            conn.execute(
                "UPDATE users SET is_active = ? WHERE id = ?",
                (1 if is_active else 0, user_id),
            )
            if not is_active:
                conn.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
    return get_user_by_id(user_id, db_path=db_path)


def record_login_failure(
    user_id: int,
    max_attempts: int = 5,
    lockout_minutes: int = 15,
    db_path: str | None = None,
) -> None:
    now = datetime.now(timezone.utc)
    with get_conn(db_path) as conn:
        row = conn.execute(
            "SELECT failed_attempts FROM users WHERE id = ?", (user_id,)
        ).fetchone()
        if row is None:
            return
        attempts = int(row["failed_attempts"]) + 1
        locked_until = (
            (now + timedelta(minutes=lockout_minutes)).isoformat()
            if attempts >= max_attempts
            else None
        )
        conn.execute(
            "UPDATE users SET failed_attempts = ?, locked_until = COALESCE(?, locked_until) WHERE id = ?",
            (attempts, locked_until, user_id),
        )


def reset_login_failures(user_id: int, db_path: str | None = None) -> None:
    with get_conn(db_path) as conn:
        conn.execute(
            "UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE id = ?",
            (user_id,),
        )


# --- Sessions ---


def create_session(
    token_hash: str,
    user_id: int,
    expires_at: str,
    ip_hash: str = "",
    db_path: str | None = None,
) -> None:
    now_iso = datetime.now(timezone.utc).isoformat()
    with get_conn(db_path) as conn:
        conn.execute("DELETE FROM sessions WHERE expires_at < ?", (now_iso,))
        conn.execute(
            """
            INSERT INTO sessions (token_hash, user_id, expires_at, ip_hash, created_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (token_hash, user_id, expires_at, ip_hash, now_iso),
        )


def get_session_user(
    token_hash: str, db_path: str | None = None
) -> dict[str, Any] | None:
    now_iso = datetime.now(timezone.utc).isoformat()
    with get_conn(db_path) as conn:
        row = conn.execute(
            """
            SELECT u.id, u.username, u.full_name, u.email, u.role, u.department_id, u.is_active,
                   d.name AS department_name, s.expires_at
            FROM sessions s
            JOIN users u ON u.id = s.user_id
            LEFT JOIN departments d ON d.id = u.department_id
            WHERE s.token_hash = ? AND s.expires_at >= ? AND u.is_active = 1
            """,
            (token_hash, now_iso),
        ).fetchone()
        if row is None:
            return None
        data = dict(row)
        data["is_active"] = bool(data["is_active"])
        return data


def delete_session(token_hash: str, db_path: str | None = None) -> None:
    with get_conn(db_path) as conn:
        conn.execute("DELETE FROM sessions WHERE token_hash = ?", (token_hash,))


# --- Audit Logs (Append-Only) ---


def insert_audit_log(
    *,
    actor_id: int | None,
    actor_username: str,
    actor_role: str,
    action: str,
    complaint_id: int | None = None,
    old_status: str | None = None,
    new_status: str | None = None,
    detail: str = "",
    ip_address: str = "",
    db_path: str | None = None,
) -> int:
    now_iso = datetime.now(timezone.utc).isoformat()
    with get_conn(db_path) as conn:
        cursor = conn.execute(
            """
            INSERT INTO audit_logs (
                actor_id, actor_username, actor_role, action,
                complaint_id, old_status, new_status, detail, ip_address, timestamp
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                actor_id,
                actor_username,
                actor_role,
                action,
                complaint_id,
                old_status,
                new_status,
                detail,
                ip_address,
                now_iso,
            ),
        )
        return int(cursor.lastrowid)


def list_audit_logs(
    limit: int = 100,
    action_filter: str | None = None,
    db_path: str | None = None,
) -> list[dict[str, Any]]:
    safe_limit = max(1, min(limit, 500))
    with get_conn(db_path) as conn:
        if action_filter:
            rows = conn.execute(
                """
                SELECT * FROM audit_logs
                WHERE action = ?
                ORDER BY id DESC LIMIT ?
                """,
                (action_filter, safe_limit),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM audit_logs ORDER BY id DESC LIMIT ?",
                (safe_limit,),
            ).fetchall()
    return [dict(r) for r in rows]


def _compute_scope_stats(
    conn: sqlite3.Connection,
    *,
    department_id: int | None = None,
    overdue_cutoff: str,
) -> dict[str, Any]:
    where_clause = "WHERE c.department_id = ?" if department_id is not None else ""
    params: tuple[Any, ...] = (department_id,) if department_id is not None else ()

    status_rows = conn.execute(
        f"SELECT c.status, COUNT(*) AS cnt FROM complaints c {where_clause} GROUP BY c.status",
        params,
    ).fetchall()
    counts = {r["status"]: int(r["cnt"]) for r in status_rows}
    total = sum(counts.values())

    cat_rows = conn.execute(
        f"SELECT c.category, COUNT(*) AS cnt FROM complaints c {where_clause} GROUP BY c.category",
        params,
    ).fetchall()
    by_category = {r["category"]: int(r["cnt"]) for r in cat_rows}

    sev_rows = conn.execute(
        f"SELECT c.severity, COUNT(*) AS cnt FROM complaints c {where_clause} GROUP BY c.severity",
        params,
    ).fetchall()
    sev_raw = {int(r["severity"]): int(r["cnt"]) for r in sev_rows}
    by_severity = {str(s): sev_raw.get(s, 0) for s in (5, 4, 3, 2, 1)}

    dept_rows = conn.execute(
        f"""
        SELECT COALESCE(d.name, 'Unassigned') AS dept, COUNT(*) AS cnt
        FROM complaints c
        LEFT JOIN departments d ON d.id = c.department_id
        {where_clause}
        GROUP BY COALESCE(d.name, 'Unassigned')
        """,
        params,
    ).fetchall()
    by_department = {r["dept"]: int(r["cnt"]) for r in dept_rows}

    extra_overdue = " AND c.department_id = ?" if department_id is not None else ""
    overdue_row = conn.execute(
        f"SELECT COUNT(*) AS cnt FROM complaints c WHERE c.status != 'Closed' AND c.created_at < ?{extra_overdue}",
        (overdue_cutoff, *params),
    ).fetchone()
    flagged_row = conn.execute(
        f"SELECT COUNT(*) AS cnt FROM complaints c WHERE c.suspicious_flags != '[]'{extra_overdue}",
        params,
    ).fetchone()
    reopen_row = conn.execute(
        f"SELECT COALESCE(SUM(c.reopen_count), 0) AS total_reopens FROM complaints c {where_clause}",
        params,
    ).fetchone()

    all_rows = conn.execute(
        f"""
        SELECT c.id, c.title, c.category, c.status, c.severity, c.reopen_count, c.created_at,
               d.name AS department_name,
               (SELECT COUNT(*) FROM supporters s WHERE s.complaint_id = c.id) AS supporter_count
        FROM complaints c
        LEFT JOIN departments d ON d.id = c.department_id
        {where_clause}
        """,
        params,
    ).fetchall()

    honk_scores: list[int] = []
    active_items: list[dict[str, Any]] = []
    for row in all_rows:
        breakdown = compute_honk_breakdown(
            severity=int(row["severity"]),
            supporters=int(row["supporter_count"]),
            reopens=int(row["reopen_count"]),
            created_at=str(row["created_at"]),
        )
        honk_val = int(breakdown["total"])
        honk_scores.append(honk_val)
        if row["status"] != "Closed":
            active_items.append(
                {
                    "id": int(row["id"]),
                    "title": row["title"] or "",
                    "category": row["category"],
                    "status": row["status"],
                    "severity": int(row["severity"]),
                    "reopen_count": int(row["reopen_count"]),
                    "department_name": row["department_name"] or "Unassigned",
                    "honk_level": honk_val,
                }
            )

    active_items.sort(key=lambda item: (-item["honk_level"], item["id"]))
    closed_count = counts.get("Closed", 0)
    by_status = {
        status_name: counts.get(status_name, 0)
        for status_name in ("Open", "Assigned", "Awaiting verification", "Closed")
    }

    return {
        "total": total,
        "open": counts.get("Open", 0),
        "assigned": counts.get("Assigned", 0),
        "awaiting_verification": counts.get("Awaiting verification", 0),
        "closed": closed_count,
        "overdue": int(overdue_row["cnt"]) if overdue_row else 0,
        "flagged_reports": int(flagged_row["cnt"]) if flagged_row else 0,
        "total_reopens": int(reopen_row["total_reopens"]) if reopen_row else 0,
        "resolution_rate_pct": round((closed_count / total) * 100, 1) if total > 0 else 0.0,
        "avg_honk_level": round(sum(honk_scores) / len(honk_scores), 1) if honk_scores else 0.0,
        "by_status": by_status,
        "by_category": by_category,
        "by_severity": by_severity,
        "by_department": by_department,
        "top_priority": active_items[:5],
    }


def get_admin_stats(
    db_path: str | None = None,
    *,
    department_id: int | None = None,
) -> dict[str, Any]:
    now = datetime.now(timezone.utc)
    overdue_cutoff = (now - timedelta(days=7)).isoformat()
    with get_conn(db_path) as conn:
        citywide = _compute_scope_stats(conn, department_id=None, overdue_cutoff=overdue_cutoff)

        failed_verify_row = conn.execute(
            "SELECT COUNT(*) AS cnt FROM verification_attempts WHERE accepted = 0"
        ).fetchone()
        accepted_verify_row = conn.execute(
            "SELECT COUNT(*) AS cnt FROM verification_attempts WHERE accepted = 1"
        ).fetchone()

        verify_rows = conn.execute(
            """
            SELECT va.id, va.complaint_id, va.verdict, va.distance_m, va.accuracy_m,
                   va.accepted, va.flag_reason, va.server_timestamp,
                   c.category, c.title
            FROM verification_attempts va
            LEFT JOIN complaints c ON c.id = va.complaint_id
            ORDER BY va.id DESC
            LIMIT 8
            """
        ).fetchall()
        recent_verifications = [
            {
                "id": int(r["id"]),
                "complaint_id": int(r["complaint_id"]),
                "verdict": r["verdict"],
                "distance_m": round(float(r["distance_m"] or 0.0), 1),
                "accuracy_m": round(float(r["accuracy_m"] or 0.0), 1),
                "accepted": bool(r["accepted"]),
                "flag_reason": r["flag_reason"] or "",
                "created_at": r["server_timestamp"],
                "category": r["category"] or "",
                "title": r["title"] or "",
            }
            for r in verify_rows
        ]

        scoped_stats: dict[str, Any] | None = None
        if department_id is not None:
            dept_row = conn.execute(
                "SELECT id, name FROM departments WHERE id = ?",
                (int(department_id),),
            ).fetchone()
            scoped_stats = _compute_scope_stats(
                conn,
                department_id=int(department_id),
                overdue_cutoff=overdue_cutoff,
            )
            scoped_stats["department_id"] = int(department_id)
            scoped_stats["department_name"] = dept_row["name"] if dept_row else f"Dept #{department_id}"

    return {
        **citywide,
        "accepted_verifications": int(accepted_verify_row["cnt"]) if accepted_verify_row else 0,
        "rejected_verifications": int(failed_verify_row["cnt"]) if failed_verify_row else 0,
        "recent_verifications": recent_verifications,
        "scoped": scoped_stats,
    }


def apply_retention_policy(
    retention_days: int = 365, db_path: str | None = None
) -> dict[str, int]:
    now = datetime.now(timezone.utc)
    cutoff = (now - timedelta(days=retention_days)).isoformat()
    now_iso = now.isoformat()
    with get_conn(db_path) as conn:
        s_cur = conn.execute("DELETE FROM sessions WHERE expires_at < ?", (now_iso,))
        q_cur = conn.execute("DELETE FROM qr_tokens WHERE expires_at < ?", (now_iso,))
        c_cur = conn.execute(
            """
            UPDATE complaints
            SET reporter_browser_hash = NULL
            WHERE status = 'Closed' AND created_at < ? AND reporter_browser_hash IS NOT NULL
            """,
            (cutoff,),
        )
    return {
        "expired_sessions_deleted": s_cur.rowcount,
        "expired_qr_tokens_deleted": q_cur.rowcount,
        "complaints_anonymized": c_cur.rowcount,
    }


def reject_complaint(
    complaint_id: int,
    reason: str = "False Report",
    actor_name: str = "Admin",
    cooldown_hours: int = 24,
    created_by: int | None = None,
    db_path: str | None = None,
) -> dict[str, Any] | None:
    now = datetime.now(timezone.utc)
    now_iso = now.isoformat()
    clean_reason = reason.strip() or "False Report"
    with get_conn(db_path) as conn:
        row = conn.execute(
            "SELECT * FROM complaints WHERE id = ?", (complaint_id,)
        ).fetchone()
        if row is None:
            return None

        conn.execute(
            """
            UPDATE complaints
            SET status = 'Rejected',
                gov_note = ?
            WHERE id = ?
            """,
            (clean_reason, complaint_id),
        )
        conn.execute(
            "INSERT INTO events (complaint_id, action, detail, created_at) VALUES (?, ?, ?, ?)",
            (complaint_id, "Rejected", f"Dismissed by {actor_name}: {clean_reason}", now_iso),
        )
        _notify_complaint_owner(
            conn,
            complaint_id,
            f"Complaint #{complaint_id} was dismissed ({clean_reason}).",
            now_iso,
        )

        browser_hash = row["reporter_browser_hash"]
        if browser_hash and cooldown_hours > 0:
            expires_iso = (now + timedelta(hours=cooldown_hours)).isoformat()
            conn.execute(
                """
                INSERT INTO browser_cooldowns (browser_hash, reason, expires_at, created_by, created_at)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(browser_hash) DO UPDATE SET
                    reason = excluded.reason,
                    expires_at = excluded.expires_at,
                    created_by = excluded.created_by,
                    created_at = excluded.created_at
                """,
                (browser_hash, clean_reason, expires_iso, created_by, now_iso),
            )

        updated = conn.execute(
            "SELECT c.*, d.name AS department_name FROM complaints c LEFT JOIN departments d ON d.id = c.department_id WHERE c.id = ?",
            (complaint_id,),
        ).fetchone()
        assert updated is not None
        return _enrich_complaint(conn, updated, include_private=True)


def set_browser_cooldown(
    browser_hash: str,
    hours: int = 24,
    reason: str = "False Report",
    created_by: int | None = None,
    db_path: str | None = None,
) -> dict[str, Any]:
    now = datetime.now(timezone.utc)
    now_iso = now.isoformat()
    expires_iso = (now + timedelta(hours=hours)).isoformat()
    clean_reason = reason.strip() or "False Report"
    with get_conn(db_path) as conn:
        conn.execute(
            """
            INSERT INTO browser_cooldowns (browser_hash, reason, expires_at, created_by, created_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(browser_hash) DO UPDATE SET
                reason = excluded.reason,
                expires_at = excluded.expires_at,
                created_by = excluded.created_by,
                created_at = excluded.created_at
            """,
            (browser_hash, clean_reason, expires_iso, created_by, now_iso),
        )
    return {
        "browser_hash": browser_hash,
        "reason": clean_reason,
        "expires_at": expires_iso,
        "created_at": now_iso,
    }


def get_active_browser_cooldown(
    browser_hash: str,
    db_path: str | None = None,
) -> dict[str, Any] | None:
    if not browser_hash:
        return None
    now_iso = datetime.now(timezone.utc).isoformat()
    with get_conn(db_path) as conn:
        row = conn.execute(
            """
            SELECT id, browser_hash, reason, expires_at, created_at
            FROM browser_cooldowns
            WHERE browser_hash = ? AND expires_at > ?
            """,
            (browser_hash, now_iso),
        ).fetchone()
        return dict(row) if row is not None else None


def get_active_city_notice(db_path: str | None = None) -> dict[str, Any] | None:
    with get_conn(db_path) as conn:
        row = conn.execute(
            """
            SELECT id, title, message, is_active, created_by, created_at
            FROM city_notices
            WHERE is_active = 1
            ORDER BY id DESC
            LIMIT 1
            """
        ).fetchone()
        if row is None:
            return None
        data = dict(row)
        data["is_active"] = bool(data["is_active"])
        return data


def set_city_notice(
    *,
    message: str,
    title: str = "City Notice",
    is_active: bool = True,
    created_by: int | None = None,
    db_path: str | None = None,
) -> dict[str, Any]:
    now_iso = datetime.now(timezone.utc).isoformat()
    clean_title = title.strip() or "City Notice"
    clean_message = message.strip()
    with get_conn(db_path) as conn:
        conn.execute("UPDATE city_notices SET is_active = 0 WHERE is_active = 1")
        cursor = conn.execute(
            """
            INSERT INTO city_notices (title, message, is_active, created_by, created_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (clean_title, clean_message, 1 if is_active else 0, created_by, now_iso),
        )
        notice_id = int(cursor.lastrowid)
        row = conn.execute(
            "SELECT id, title, message, is_active, created_by, created_at FROM city_notices WHERE id = ?",
            (notice_id,),
        ).fetchone()
        assert row is not None
        data = dict(row)
        data["is_active"] = bool(data["is_active"])
        return data


def seed_default_departments(db_path: str | None = None) -> None:
    with get_conn(db_path) as conn:
        row = conn.execute("SELECT COUNT(*) AS cnt FROM departments").fetchone()
        if row and int(row["cnt"]) > 0:
            return
    defaults = [
        ("Roads & Infrastructure", "Potholes, road surface damage, footpaths"),
        ("Solid Waste Management", "Garbage collection and waste accumulation"),
        ("Street Lighting", "Broken streetlights and electrical poles"),
        ("Water & Drainage", "Water pipe leaks and drainage blockages"),
        ("General Civic Works", "Other municipal infrastructure maintenance"),
    ]
    for name, desc in defaults:
        create_department(name, desc, db_path=db_path)


def seed_sample_data(db_path: str | None = None) -> None:
    seed_default_departments(db_path=db_path)
    with get_conn(db_path) as conn:
        count_row = conn.execute("SELECT COUNT(*) AS cnt FROM complaints").fetchone()
        if count_row and int(count_row["cnt"]) > 0:
            return

    now = datetime.now(timezone.utc)
    samples = [
        {
            "title": "Deep pothole near Shivajinagar bus stop",
            "category": "potholes",
            "severity": 4,
            "description": "Large water-filled pothole near the main bus stop slowing morning traffic and splashing commuters. #PotholeAlert #Shivajinagar #RoadSafety",
            "lat": 18.5204,
            "lng": 73.8567,
            "before_photo": "/static/images/samples/pothole-before.jpg",
            "created_at": (now - timedelta(days=3)).isoformat(),
        },
        {
            "title": "Overflowing garbage bin at Laxmi Road market",
            "category": "garbage",
            "severity": 3,
            "description": "Municipal waste bin overflowing onto the footpath beside the vegetable market, causing foul smell. #SwachhBharat #GarbageOverflow #LaxmiRoad",
            "lat": 18.5221,
            "lng": 73.8589,
            "before_photo": "/static/images/samples/garbage-before.jpg",
            "created_at": (now - timedelta(days=2)).isoformat(),
        },
        {
            "title": "Dark pedestrian crossing on FC Road",
            "category": "broken_streetlights",
            "severity": 5,
            "description": "Two consecutive LED streetlights out near the pedestrian crossing, creating a blind spot at night. #StreetlightOut #NightSafety #FCRoad",
            "lat": 18.5189,
            "lng": 73.8542,
            "before_photo": "/static/images/samples/streetlight-before.jpg",
            "created_at": (now - timedelta(days=5)).isoformat(),
        },
        {
            "title": "Burst water pipeline near Kothrud depot",
            "category": "water_leaks",
            "severity": 4,
            "description": "Continuous clean water leakage from underground supply line flooding the service lane. #WaterLeak #SaveWater #Kothrud",
            "lat": 18.5162,
            "lng": 73.8518,
            "before_photo": "/static/images/samples/waterleak-before.jpg",
            "created_at": (now - timedelta(days=1)).isoformat(),
        },
    ]

    for s in samples:
        created = create_complaint(
            title=s["title"],
            category=s["category"],
            severity=s["severity"],
            description=s["description"],
            lat=s["lat"],
            lng=s["lng"],
            before_photo=s["before_photo"],
            is_sample=True,
            created_at=s["created_at"],
            db_path=db_path,
        )
        if s["category"] == "broken_streetlights":
            assign_complaint(
                created["id"],
                assignee="Street Lighting Team",
                progress_note="Electrician team dispatched with replacement LED drivers.",
                gov_note="Crew scheduled for tonight 8 PM.",
                after_photo=None,
                db_path=db_path,
            )
        elif s["category"] == "potholes":
            assign_complaint(
                created["id"],
                assignee="Roads & Infrastructure Crew",
                progress_note="Asphalt patching completed, awaiting citizen verification.",
                gov_note="Resurfaced with hot-mix asphalt; please verify on-site.",
                after_photo="/static/images/samples/pothole-after.jpg",
                db_path=db_path,
            )
