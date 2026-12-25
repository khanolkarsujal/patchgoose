from __future__ import annotations

import io
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image

import auth
import db
import main
import rules
import security


def _make_png_bytes(color: tuple[int, int, int] = (200, 90, 30)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (64, 64), color=color).save(buf, format="PNG")
    return buf.getvalue()


def _make_jpeg_bytes(color: tuple[int, int, int] = (40, 140, 80)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (64, 64), color=color).save(buf, format="JPEG")
    return buf.getvalue()


def test_validations() -> None:
    assert rules.validate_category(" Potholes ") == "potholes"
    with pytest.raises(ValueError):
        rules.validate_category("aliens")

    assert rules.validate_severity(1) == 1
    assert rules.validate_severity(5) == 5
    with pytest.raises(ValueError):
        rules.validate_severity(6)

    assert rules.validate_coordinates(18.52, 73.85) == (18.52, 73.85)
    with pytest.raises(ValueError):
        rules.validate_coordinates(91.0, 73.85)

    assert rules.validate_photo("image/jpeg", 1024) == ".jpg"
    assert rules.validate_photo("image/png", 1024) == ".png"
    with pytest.raises(ValueError):
        rules.validate_photo("image/gif", 1024)
    with pytest.raises(ValueError):
        rules.validate_photo("image/png", rules.MAX_PHOTO_BYTES + 1)


def test_honk_breakdown() -> None:
    now = datetime(2026, 12, 25, 12, 0, tzinfo=timezone.utc)
    created = (now - timedelta(days=4)).isoformat()
    breakdown = rules.compute_honk_breakdown(
        severity=3, supporters=2, reopens=1, created_at=created, now=now
    )
    assert breakdown == {
        "total": 3 * 10 + 2 * 5 + 1 * 15 + 4,
        "severity_points": 30,
        "supporter_points": 10,
        "reopen_points": 15,
        "days_open": 4,
    }


def test_duplicate_within_50m() -> None:
    complaints = [
        {"id": 1, "category": "potholes", "status": "Open", "lat": 18.5204, "lng": 73.8567},
        {"id": 2, "category": "potholes", "status": "Closed", "lat": 18.5204, "lng": 73.8567},
    ]
    match = rules.find_nearby_duplicate(complaints, "potholes", 18.5205, 73.8567)
    assert match is not None
    assert match["id"] == 1

    far_match = rules.find_nearby_duplicate(complaints, "potholes", 18.5304, 73.8567)
    assert far_match is None


def test_verify_distance_enforced() -> None:
    dist = rules.validate_verification_eligibility(
        status="Awaiting verification",
        complaint_lat=18.5204,
        complaint_lng=73.8567,
        user_lat=18.5205,
        user_lng=73.8567,
    )
    assert dist <= 100.0

    with pytest.raises(ValueError, match="within 100 m"):
        rules.validate_verification_eligibility(
            status="Awaiting verification",
            complaint_lat=18.5204,
            complaint_lng=73.8567,
            user_lat=18.5254,
            user_lng=73.8567,
        )


def test_full_end_to_end_flow(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    test_db = str(tmp_path / "test.db")
    monkeypatch.setenv("PATCHGOOSE_DB", test_db)
    monkeypatch.setenv("COOKIE_SECURE", "false")
    monkeypatch.setenv("BOOTSTRAP_ADMIN_USERNAME", "superadmin")
    monkeypatch.setenv("BOOTSTRAP_ADMIN_PASSWORD", "StrongPass!2026")
    monkeypatch.setattr(main, "UPLOADS_DIR", tmp_path / "uploads")
    monkeypatch.setattr(main, "BACKUPS_DIR", tmp_path / "backups")
    (tmp_path / "uploads").mkdir(exist_ok=True)
    security.rate_limiter.reset()

    db.init_db(test_db)
    auth.bootstrap_admin_from_env(test_db)

    with TestClient(main.app) as client:
        # 1. Citizen creates complaint with valid PNG photo
        res = client.post(
            "/api/complaints",
            data={
                "category": "water_leaks",
                "severity": "4",
                "description": "Broken pipe flooding lane",
                "lat": "18.5204",
                "lng": "73.8567",
                "browser_id": "citizen-browser-1",
                "capture_source": "live_camera",
            },
            files={"photo": ("before.png", _make_png_bytes(), "image/png")},
        )
        assert res.status_code == 201
        cid = res.json()["data"]["id"]

        # 2. Duplicate check within 50 m
        dup_res = client.get(
            "/api/complaints/nearby-duplicate",
            params={"category": "water_leaks", "lat": 18.5205, "lng": 73.8567},
        )
        assert dup_res.status_code == 200
        assert dup_res.json()["data"]["duplicate"]["id"] == cid

        # 3. Support existing complaint (1 per browser)
        sup_res = client.post(
            f"/api/complaints/{cid}/support", json={"browser_id": "browser-1"}
        )
        assert sup_res.status_code == 200
        assert sup_res.json()["data"]["added"] is True
        assert sup_res.json()["data"]["complaint"]["supporters"] == 1

        dup_sup = client.post(
            f"/api/complaints/{cid}/support", json={"browser_id": "browser-1"}
        )
        assert dup_sup.status_code == 200
        assert dup_sup.json()["data"]["added"] is False

        # 4. Admin route rejects unauthenticated user
        bad_admin = client.get("/api/admin/complaints")
        assert bad_admin.status_code == 401

        # 5. Admin logs in with Argon2id session cookie
        login_res = client.post(
            "/api/auth/login",
            json={"username": "superadmin", "password": "StrongPass!2026"},
        )
        assert login_res.status_code == 200

        # Admin assigns -> Assigned, then uploads after photo -> Awaiting verification
        assign_only = client.post(
            f"/api/admin/complaints/{cid}/assign",
            data={"assignee": "Water Works"},
        )
        assert assign_only.status_code == 200
        assert assign_only.json()["data"]["status"] == "Assigned"

        after_res = client.post(
            f"/api/admin/complaints/{cid}/after-photo",
            data={"capture_source": "live_camera"},
            files={"after_photo": ("after.jpg", _make_jpeg_bytes(), "image/jpeg")},
        )
        assert after_res.status_code == 200
        assert after_res.json()["data"]["status"] == "Awaiting verification"

        # Admins cannot verify repairs themselves
        admin_self_verify = client.post(
            f"/api/complaints/{cid}/verify",
            json={"verdict": "fixed", "lat": 18.5204, "lng": 73.8567},
        )
        assert admin_self_verify.status_code == 403

        # Logout so citizen / verifier acts separately
        client.post("/api/auth/logout")

        # 6. Server rejects verify > 100 m away
        far_verify = client.post(
            f"/api/complaints/{cid}/verify",
            json={"verdict": "fixed", "lat": 18.5304, "lng": 73.8567},
        )
        assert far_verify.status_code == 400
        assert far_verify.json()["ok"] is False

        # 7. On-site "Still broken" reopens with higher honk level
        reopen_res = client.post(
            f"/api/complaints/{cid}/verify",
            json={"verdict": "still_broken", "lat": 18.5204, "lng": 73.8567, "accuracy_m": 15.0},
        )
        assert reopen_res.status_code == 200
        reopened = reopen_res.json()["data"]
        assert reopened["status"] == "Open"
        assert reopened["reopen_count"] == 1
        assert reopened["honk_breakdown"]["reopen_points"] == 15

        # 8. Admin logs back in, assigns again with after photo -> Awaiting verification
        assert client.post(
            "/api/auth/login",
            json={"username": "superadmin", "password": "StrongPass!2026"},
        ).status_code == 200

        re_assign = client.post(
            f"/api/admin/complaints/{cid}/assign",
            data={"assignee": "Water Works", "capture_source": "live_camera"},
            files={"after_photo": ("after2.jpg", _make_jpeg_bytes((20, 90, 200)), "image/jpeg")},
        )
        assert re_assign.status_code == 200
        assert re_assign.json()["data"]["status"] == "Awaiting verification"
        client.post("/api/auth/logout")

        # 9. On-site "Fixed" -> Closed
        close_res = client.post(
            f"/api/complaints/{cid}/verify",
            json={"verdict": "fixed", "lat": 18.5204, "lng": 73.8567, "accuracy_m": 12.0},
        )
        assert close_res.status_code == 200
        assert close_res.json()["data"]["status"] == "Closed"


def test_report_proximity_and_rejected_transitions() -> None:
    assert rules.REPORT_RADIUS_M == 200.0
    dist = rules.validate_report_proximity(18.5204, 73.8567, 18.5210, 73.8567)
    assert dist <= 200.0

    with pytest.raises(ValueError, match="within 200 m"):
        rules.validate_report_proximity(18.5204, 73.8567, 18.5250, 73.8567)

    assert "Rejected" in rules.ALLOWED_STATUSES
    assert rules.can_transition("Open", "Rejected") is True
    assert rules.can_transition("Assigned", "Rejected") is True
    assert rules.can_transition("Awaiting verification", "Rejected") is True
    assert rules.can_transition("Closed", "Rejected") is False
    assert rules.can_transition("Rejected", "Open") is False

    complaints = [
        {"id": 1, "category": "potholes", "status": "Rejected", "lat": 18.5204, "lng": 73.8567},
    ]
    assert rules.find_nearby_duplicate(complaints, "potholes", 18.5204, 73.8567) is None


def test_demo_login_reject_cooldown_proximity_and_city_notice(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    test_db = str(tmp_path / "test_features.db")
    monkeypatch.setenv("PATCHGOOSE_DB", test_db)
    monkeypatch.setenv("COOKIE_SECURE", "false")
    monkeypatch.setattr(main, "UPLOADS_DIR", tmp_path / "uploads")
    monkeypatch.setattr(main, "BACKUPS_DIR", tmp_path / "backups")
    (tmp_path / "uploads").mkdir(exist_ok=True)
    security.rate_limiter.reset()

    db.init_db(test_db)
    db.seed_sample_data(test_db)

    with TestClient(main.app) as client:
        # 1. Sample data check
        samples_res = client.get("/api/complaints")
        assert samples_res.status_code == 200
        samples = samples_res.json()["data"]
        assert len(samples) == 38
        statuses = {s["status"] for s in samples}
        assert "Assigned" in statuses
        assert "Awaiting verification" in statuses
        assert "Closed" in statuses
        photos = {s["before_photo"] for s in samples}
        assert len(photos) == 38
        assert "/static/images/samples/pothole-before.jpg" in photos
        assert "/static/images/samples/garbage-before.jpg" in photos
        assert "/static/images/samples/streetlight-before.jpg" in photos
        assert "/static/images/samples/waterleak-before.jpg" in photos
        pothole = next(s for s in samples if s["category"] == "potholes" and s.get("after_photo"))
        assert str(pothole["after_photo"]).startswith("/static/images/samples/")

        feed_a = client.get("/api/complaints?sort=feed&seed=101").json()["data"]
        feed_b = client.get("/api/complaints?sort=feed&seed=202").json()["data"]
        assert len(feed_a) == 38 and len(feed_b) == 38
        assert [x["id"] for x in feed_a] != [x["id"] for x in feed_b]

        # 2. Proximity check (>200m rejected, <=200m accepted)
        far_res = client.post(
            "/api/complaints",
            data={
                "category": "potholes",
                "severity": "3",
                "description": "Far away pin",
                "lat": "18.5204",
                "lng": "73.8567",
                "reporter_lat": "18.5300",
                "reporter_lng": "73.8567",
                "browser_id": "bad-actor-browser",
                "capture_source": "live_camera",
            },
            files={"photo": ("p.png", _make_png_bytes(), "image/png")},
        )
        assert far_res.status_code == 400
        assert far_res.json()["error_code"] == "proximity_error"

        ok_res = client.post(
            "/api/complaints",
            data={
                "category": "potholes",
                "severity": "3",
                "description": "Suspicious report within 200m",
                "lat": "18.5204",
                "lng": "73.8567",
                "reporter_lat": "18.5206",
                "reporter_lng": "73.8567",
                "browser_id": "bad-actor-browser",
                "capture_source": "live_camera",
            },
            files={"photo": ("p.png", _make_png_bytes(), "image/png")},
        )
        assert ok_res.status_code == 201
        cid = ok_res.json()["data"]["id"]

        # 3. 1-click demo login (officer & admin)
        off_login = client.post("/api/auth/demo-login", json={"role": "officer"})
        assert off_login.status_code == 200
        assert off_login.json()["data"]["user"]["role"] == "Department Officer"

        adm_login = client.post("/api/auth/demo-login", json={"role": "admin"})
        assert adm_login.status_code == 200
        assert adm_login.json()["data"]["user"]["role"] == "Municipal Corporation Admin"

        # 4. City Notice GET/POST
        notice_post = client.post(
            "/api/city-notice",
            json={"title": "Monsoon Alert", "message": "Drainage crews on standby.", "is_active": True},
        )
        assert notice_post.status_code == 200
        assert notice_post.json()["data"]["message"] == "Drainage crews on standby."

        notice_get = client.get("/api/city-notice")
        assert notice_get.status_code == 200
        assert notice_get.json()["data"]["title"] == "Monsoon Alert"

        # 5. Assign with gov_note
        sample_open = next(s for s in samples if s["status"] == "Open")
        assign_res = client.post(
            f"/api/admin/complaints/{sample_open['id']}/assign",
            data={"assignee": "Ward Crew", "gov_note": "ETA 4 hours"},
        )
        assert assign_res.status_code == 200
        assert assign_res.json()["data"]["gov_note"] == "ETA 4 hours"

        # 6. Reject complaint -> excluded from public list + 24h cooldown enforced
        reject_res = client.post(
            f"/api/admin/complaints/{cid}/reject",
            json={"reason": "False Report"},
        )
        assert reject_res.status_code == 200
        assert reject_res.json()["data"]["status"] == "Rejected"

        public_ids = [c["id"] for c in client.get("/api/complaints").json()["data"]]
        assert cid not in public_ids

        blocked_res = client.post(
            "/api/complaints",
            data={
                "category": "garbage",
                "severity": "2",
                "description": "Another report during cooldown",
                "lat": "18.5204",
                "lng": "73.8567",
                "browser_id": "bad-actor-browser",
                "capture_source": "live_camera",
            },
            files={"photo": ("p2.png", _make_png_bytes(), "image/png")},
        )
        assert blocked_res.status_code == 429
        assert blocked_res.json()["error_code"] == "reporting_cooldown"


def test_complaint_comments_and_persistence(tmp_path: Path, monkeypatch) -> None:
    db_path = tmp_path / "comments_test.db"
    monkeypatch.setenv("PATCHGOOSE_DB", str(db_path))
    monkeypatch.setenv("APP_ENV", "testing")
    monkeypatch.setenv("SESSION_SECRET", "test-secret-for-pytest-only-123456")

    with TestClient(main.app) as client:
        complaints = client.get("/api/complaints").json()["data"]
        cid = complaints[0]["id"]

        res_empty = client.get(f"/complaints/{cid}/comments")
        assert res_empty.status_code == 200
        assert res_empty.json()["data"]["comment_count"] == 0

        res_bad = client.post(f"/complaints/{cid}/comments", json={"author_name": "Saad", "body": "   "})
        assert res_bad.status_code == 400

        res_post = client.post(
            f"/complaints/{cid}/comments",
            json={"author_name": "Saad", "body": "Crew checked the junction."},
        )
        assert res_post.status_code == 201
        assert res_post.json()["data"]["comment_count"] == 1
        assert res_post.json()["data"]["comment"]["author_name"] == "Saad"

    # Re-open app on the same SQLite DB to verify persistence across restarts
    with TestClient(main.app) as client2:
        res_list = client2.get(f"/api/complaints/{cid}/comments")
        assert res_list.status_code == 200
        assert res_list.json()["data"]["comment_count"] == 1
        assert res_list.json()["data"]["comments"][0]["body"] == "Crew checked the junction."
        detail = client2.get(f"/api/complaints/{cid}").json()["data"]
        assert detail["comment_count"] == 1
