from __future__ import annotations

import io
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image

import auth
import backup
import db
import main
import security


def _png_bytes(color: tuple[int, int, int] = (120, 80, 40), with_exif: bool = False) -> bytes:
    buf = io.BytesIO()
    img = Image.new("RGB", (80, 80), color=color)
    if with_exif:
        exif = Image.Exif()
        exif[0x010F] = "TestCameraPhone"  # Make tag
        img.save(buf, format="JPEG", exif=exif)
    else:
        img.save(buf, format="PNG")
    return buf.getvalue()


def _setup_test_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> str:
    test_db = str(tmp_path / "sec.db")
    monkeypatch.setenv("PATCHGOOSE_DB", test_db)
    monkeypatch.setenv("COOKIE_SECURE", "false")
    monkeypatch.setenv("BOOTSTRAP_ADMIN_USERNAME", "rootadmin")
    monkeypatch.setenv("BOOTSTRAP_ADMIN_PASSWORD", "RootAdmin!2026")
    monkeypatch.setenv("BACKUP_ENCRYPTION_KEY", "super-secret-backup-passphrase-2026")
    monkeypatch.setattr(main, "UPLOADS_DIR", tmp_path / "uploads")
    monkeypatch.setattr(main, "BACKUPS_DIR", tmp_path / "backups")
    (tmp_path / "uploads").mkdir(exist_ok=True)
    (tmp_path / "backups").mkdir(exist_ok=True)
    security.rate_limiter.reset()
    db.init_db(test_db)
    db.seed_default_departments(test_db)
    auth.bootstrap_admin_from_env(test_db)
    return test_db


def test_auth_rbac_and_audit_logs(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    test_db = _setup_test_env(tmp_path, monkeypatch)
    db.create_user(
        username="dept_user",
        password_hash=auth.hash_password("DeptUser!2026"),
        role="Department Admin",
        department_id=1,
        db_path=test_db,
    )
    db.create_user(
        username="verifier_user",
        password_hash=auth.hash_password("Verifier!2026"),
        role="Verifier",
        department_id=None,
        db_path=test_db,
    )

    with TestClient(main.app) as client:
        # Invalid login
        bad = client.post(
            "/api/auth/login",
            json={"username": "rootadmin", "password": "wrong-password"},
        )
        assert bad.status_code == 401

        # Login as Verifier -> allowed /api/admin/complaints, forbidden on assign & audit logs
        assert client.post(
            "/api/auth/login",
            json={"username": "verifier_user", "password": "Verifier!2026"},
        ).status_code == 200

        assert client.get("/api/admin/complaints").status_code == 200
        assert client.get("/api/admin/audit-logs").status_code == 403
        assert client.post(
            "/api/admin/complaints/1/assign",
            data={"assignee": "Someone"},
        ).status_code == 403
        client.post("/api/auth/logout")

        # Login as Department Admin -> forbidden on user creation and audit logs
        assert client.post(
            "/api/auth/login",
            json={"username": "dept_user", "password": "DeptUser!2026"},
        ).status_code == 200
        assert client.get("/api/admin/audit-logs").status_code == 403
        assert client.post(
            "/api/admin/users",
            json={"username": "newu", "password": "Password!2026", "role": "Verifier"},
        ).status_code == 403
        client.post("/api/auth/logout")

        # Login as Super Admin -> can view audit logs & confirm failed login was logged without passwords
        assert client.post(
            "/api/auth/login",
            json={"username": "rootadmin", "password": "RootAdmin!2026"},
        ).status_code == 200
        logs_res = client.get("/api/admin/audit-logs")
        assert logs_res.status_code == 200
        logs = logs_res.json()["data"]
        actions = [entry["action"] for entry in logs]
        assert "login_failed" in actions
        assert "login_success" in actions
        assert all("wrong-password" not in entry["detail"] for entry in logs)


def test_rate_limiting_login_and_reports(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _setup_test_env(tmp_path, monkeypatch)
    monkeypatch.setenv("RATE_LIMIT_LOGIN_MAX", "3")
    monkeypatch.setenv("RATE_LIMIT_REPORT_MAX", "2")

    with TestClient(main.app) as client:
        for _ in range(3):
            res = client.post(
                "/api/auth/login",
                json={"username": "rootadmin", "password": "bad"},
            )
            assert res.status_code == 401
        blocked = client.post(
            "/api/auth/login",
            json={"username": "rootadmin", "password": "bad"},
        )
        assert blocked.status_code == 429

        for idx in range(2):
            r = client.post(
                "/api/complaints",
                data={
                    "category": "potholes",
                    "severity": "3",
                    "description": f"Rate test pothole {idx}",
                    "lat": "18.5204",
                    "lng": "73.8567",
                    "browser_id": "spam-browser",
                },
            )
            assert r.status_code == 201
        r_limit = client.post(
            "/api/complaints",
            data={
                "category": "potholes",
                "severity": "3",
                "description": "Rate test pothole 3",
                "lat": "18.5204",
                "lng": "73.8567",
                "browser_id": "spam-browser",
            },
        )
        assert r_limit.status_code == 429


def test_image_upload_security_and_exif_stripping(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _setup_test_env(tmp_path, monkeypatch)

    # Disguised/fake PNG header rejected
    with pytest.raises(ValueError, match="Corrupted|Invalid"):
        security.sanitize_and_validate_image(b"\x89PNG\r\n\x1a\nfake", "image/png")

    # Script payload rejected
    with pytest.raises(ValueError):
        security.sanitize_and_validate_image(b"<script>alert(1)</script>", "image/png")

    # Oversized rejected
    with pytest.raises(ValueError, match="5 MB"):
        security.sanitize_and_validate_image(b"x" * (5 * 1024 * 1024 + 1), "image/jpeg")

    # EXIF metadata is stripped during JPEG re-encoding
    jpeg_with_exif = _png_bytes(with_exif=True)
    processed = security.sanitize_and_validate_image(jpeg_with_exif, "image/jpeg")
    assert processed.extension == ".jpg"
    assert len(processed.dhash) == 16
    with Image.open(io.BytesIO(processed.clean_bytes)) as clean_img:
        assert len(clean_img.getexif()) == 0


def test_sqli_protection_and_privacy(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _setup_test_env(tmp_path, monkeypatch)

    with TestClient(main.app) as client:
        # Attempt SQLi in query filters
        bad_status = client.get("/api/complaints", params={"status": "Open' OR 1=1--"})
        assert bad_status.status_code == 400
        bad_sort = client.get("/api/complaints", params={"sort": "id DESC; DROP TABLE users;--"})
        assert bad_sort.status_code == 400

        # Submit complaint with SQLi-looking description -> safely stored as literal text
        sqli_desc = "'; DROP TABLE complaints; --"
        created = client.post(
            "/api/complaints",
            data={
                "category": "garbage",
                "severity": "3",
                "description": sqli_desc,
                "lat": "18.5204",
                "lng": "73.8567",
                "browser_id": "private-browser-token-xyz",
            },
        )
        assert created.status_code == 201
        cid = created.json()["data"]["id"]

        # Public view must NOT expose browser IDs, IP addresses, or suspicious flags
        pub = client.get(f"/api/complaints/{cid}").json()["data"]
        assert pub["description"] == sqli_desc
        assert "reporter_browser_hash" not in pub
        assert "browser_id" not in pub
        assert "suspicious_flags" not in pub


def test_gps_spoofing_checks_and_qr_verification(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    test_db = _setup_test_env(tmp_path, monkeypatch)

    with TestClient(main.app) as client:
        comp = client.post(
            "/api/complaints",
            data={
                "category": "potholes",
                "severity": "4",
                "description": "Pothole at junction",
                "lat": "18.5204",
                "lng": "73.8567",
            },
        ).json()["data"]
        cid = comp["id"]

        client.post(
            "/api/auth/login",
            json={"username": "rootadmin", "password": "RootAdmin!2026"},
        )
        client.post(
            f"/api/admin/complaints/{cid}/assign",
            data={"assignee": "Roads Team", "capture_source": "live_camera"},
            files={"after_photo": ("after.png", _png_bytes((20, 200, 40)), "image/png")},
        )
        qr_res = client.post(f"/api/admin/complaints/{cid}/qr-token")
        assert qr_res.status_code == 200
        qr_token = qr_res.json()["data"]["qr_token"]
        client.post("/api/auth/logout")

        # Stale GPS timestamp rejected
        stale_ts = (datetime.now(timezone.utc) - timedelta(minutes=20)).isoformat()
        stale_res = client.post(
            f"/api/complaints/{cid}/verify",
            json={
                "verdict": "fixed",
                "lat": 18.5204,
                "lng": 73.8567,
                "accuracy_m": 10.0,
                "client_timestamp": stale_ts,
            },
        )
        assert stale_res.status_code == 400

        # Coarse GPS accuracy rejected
        coarse_res = client.post(
            f"/api/complaints/{cid}/verify",
            json={
                "verdict": "fixed",
                "lat": 18.5204,
                "lng": 73.8567,
                "accuracy_m": 500.0,
            },
        )
        assert coarse_res.status_code == 400

        # Valid QR token + on-site coordinates succeeds
        ok_res = client.post(
            f"/api/complaints/{cid}/verify",
            json={
                "verdict": "fixed",
                "lat": 18.5204,
                "lng": 73.8567,
                "accuracy_m": 15.0,
                "qr_token": qr_token,
            },
        )
        assert ok_res.status_code == 200
        assert ok_res.json()["data"]["status"] == "Closed"

        attempts = db.get_recent_verification_attempts(cid, db_path=test_db)
        assert len(attempts) == 3


def test_encrypted_backup_and_restore(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    test_db = _setup_test_env(tmp_path, monkeypatch)
    uploads_dir = tmp_path / "uploads"
    backups_dir = tmp_path / "backups"
    enc_key = "strong-backup-passphrase-2026"

    with TestClient(main.app) as client:
        res = client.post(
            "/api/complaints",
            data={
                "category": "broken_streetlights",
                "severity": "5",
                "description": "Lamp post out before backup",
                "lat": "18.5204",
                "lng": "73.8567",
                "capture_source": "live_camera",
            },
            files={"photo": ("lamp.png", _png_bytes((220, 220, 30)), "image/png")},
        )
        assert res.status_code == 201
        photo_name = Path(res.json()["data"]["before_photo"]).name

    bak_path = backup.create_backup(
        db_path=Path(test_db),
        uploads_dir=uploads_dir,
        backups_dir=backups_dir,
        encryption_key=enc_key,
        label="test",
    )
    assert bak_path.exists()

    verified = backup.verify_backup(bak_path, enc_key)
    assert verified["valid"] is True
    assert verified["upload_count"] == 1

    # Wrong key fails decryption
    with pytest.raises(ValueError, match="invalid key"):
        backup.verify_backup(bak_path, "wrong-passphrase-123")

    # Wipe DB + uploads, then restore and verify data & photo return
    Path(test_db).unlink()
    (uploads_dir / photo_name).unlink()
    assert not (uploads_dir / photo_name).exists()

    restored = backup.restore_backup(
        backup_path=bak_path,
        db_path=Path(test_db),
        uploads_dir=uploads_dir,
        encryption_key=enc_key,
    )
    assert restored["restored"] is True
    assert (uploads_dir / photo_name).exists()
    items = db.list_complaints(db_path=test_db)
    assert any(c["description"] == "Lamp post out before backup" for c in items)


def test_camera_only_photo_video_and_xss_security(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    test_db = _setup_test_env(tmp_path, monkeypatch)

    with TestClient(main.app) as client:
        # 1. Non-camera gallery/screenshot image without EXIF or live_camera is blocked
        non_cam = client.post(
            "/api/complaints",
            data={
                "category": "potholes",
                "severity": "3",
                "description": "Uploaded non-camera screenshot",
                "lat": "18.5204",
                "lng": "73.8567",
            },
            files={"photo": ("screenshot.png", _png_bytes(), "image/png")},
        )
        assert non_cam.status_code == 400
        assert non_cam.json()["error_code"] == "camera_required"

        # 2. XSS script input blocked and logged
        xss_res = client.post(
            "/api/complaints",
            data={
                "category": "potholes",
                "severity": "3",
                "description": "<script>alert('xss')</script>",
                "lat": "18.5204",
                "lng": "73.8567",
            },
        )
        assert xss_res.status_code == 400
        assert xss_res.json()["error_code"] == "security_blocked_input"

        # 3. Non-camera / fake video rejected
        bad_vid = client.post(
            "/api/complaints",
            data={
                "category": "potholes",
                "severity": "4",
                "description": "Testing fake video upload",
                "lat": "18.5204",
                "lng": "73.8567",
                "capture_source": "live_camera",
            },
            files={
                "photo": ("cam.png", _png_bytes(), "image/png"),
                "video": ("fake.webm", b"not-a-real-video", "video/webm"),
            },
        )
        assert bad_vid.status_code == 400
        assert bad_vid.json()["error_code"] == "camera_video_required"

        # 4. Real camera EXIF JPEG photo + valid live camera WebM video accepted
        cam_jpeg = _png_bytes(with_exif=True)
        valid_webm = b"\x1a\x45\xdf\xa3" + (b"\x00" * 128)
        ok_res = client.post(
            "/api/complaints",
            data={
                "title": "Camera photo and video complaint",
                "category": "water_leaks",
                "severity": "5",
                "description": "Water main burst captured live",
                "lat": "18.5204",
                "lng": "73.8567",
                "video_capture_source": "live_camera",
            },
            files={
                "photo": ("camera.jpg", cam_jpeg, "image/jpeg"),
                "video": ("live.webm", valid_webm, "video/webm"),
            },
        )
        assert ok_res.status_code == 201
        data = ok_res.json()["data"]
        assert data["before_photo"].endswith(".jpg")
        assert data["before_video"].endswith(".webm")

        # Confirm security blocks were recorded in audit_logs
        logs = db.list_audit_logs(limit=20, db_path=test_db)
        actions = {entry["action"] for entry in logs}
        assert "security_blocked_upload" in actions
        assert "security_blocked_input" in actions
