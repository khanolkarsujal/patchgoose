from __future__ import annotations

from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import db
import main
import rules


def test_validations() -> None:
    assert rules.validate_category(" Potholes ") == "potholes"
    assert rules.validate_category("drainage_flooding") == "drainage_flooding"
    assert rules.validate_category("other", "Stray Cattle") == "other:stray cattle"
    with pytest.raises(ValueError):
        rules.validate_category("other", "")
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

    # ~1 km away -> no match
    far_match = rules.find_nearby_duplicate(complaints, "potholes", 18.5304, 73.8567)
    assert far_match is None


def test_verify_distance_enforced() -> None:
    # ~15 m away -> allowed
    dist = rules.validate_verification_eligibility(
        status="Awaiting verification",
        complaint_lat=18.5204,
        complaint_lng=73.8567,
        user_lat=18.5205,
        user_lng=73.8567,
    )
    assert dist <= 100.0

    # ~550 m away -> rejected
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
    monkeypatch.setenv("ADMIN_KEY", "secret-key")
    monkeypatch.setattr(main, "UPLOADS_DIR", tmp_path / "uploads")
    (tmp_path / "uploads").mkdir(exist_ok=True)

    db.init_db(test_db)

    with TestClient(main.app) as client:
        # 1. Create complaint with photo
        res = client.post(
            "/api/complaints",
            data={
                "category": "water_leaks",
                "severity": "4",
                "description": "Broken pipe flooding lane",
                "lat": "18.5204",
                "lng": "73.8567",
            },
            files={"photo": ("before.png", b"\x89PNG\r\n\x1a\nfake", "image/png")},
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

        # 3. Support existing complaint
        sup_res = client.post(
            f"/api/complaints/{cid}/support", json={"browser_id": "browser-1"}
        )
        assert sup_res.status_code == 200
        assert sup_res.json()["data"]["added"] is True
        assert sup_res.json()["data"]["complaint"]["supporters"] == 1

        # 4. Admin key enforced
        bad_admin = client.get("/api/admin/complaints")
        assert bad_admin.status_code == 401

        # 5. Admin assigns + uploads after photo -> Awaiting verification
        assign_res = client.post(
            f"/api/admin/complaints/{cid}/assign",
            headers={"X-Admin-Key": "secret-key"},
            data={"assignee": "Water Works"},
            files={"after_photo": ("after.jpg", b"\xff\xd8\xff\xe0fake", "image/jpeg")},
        )
        assert assign_res.status_code == 200
        assert assign_res.json()["data"]["status"] == "Awaiting verification"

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
            json={"verdict": "still_broken", "lat": 18.5204, "lng": 73.8567},
        )
        assert reopen_res.status_code == 200
        reopened = reopen_res.json()["data"]
        assert reopened["status"] == "Open"
        assert reopened["reopen_count"] == 1
        assert reopened["honk_breakdown"]["reopen_points"] == 15

        # 8. Admin re-uploads after photo -> Awaiting verification -> on-site "Fixed" -> Closed
        re_assign = client.post(
            f"/api/admin/complaints/{cid}/assign",
            headers={"X-Admin-Key": "secret-key"},
            data={"assignee": "Water Works"},
            files={"after_photo": ("after2.jpg", b"\xff\xd8\xff\xe0fake", "image/jpeg")},
        )
        assert re_assign.status_code == 200

        close_res = client.post(
            f"/api/complaints/{cid}/verify",
            json={"verdict": "fixed", "lat": 18.5204, "lng": 73.8567},
        )
        assert close_res.status_code == 200
        assert close_res.json()["data"]["status"] == "Closed"

        # 9. Custom "Other" category + AI describe error when GEMINI_API_KEY is unset
        monkeypatch.delenv("GEMINI_API_KEY", raising=False)
        ai_res = client.post(
            "/api/ai/describe",
            json={
                "category": "other",
                "custom_category": "Open Manhole",
                "severity": 5,
                "notes": "near school",
                "language": "hi",
            },
        )
        assert ai_res.status_code == 400
        assert ai_res.json()["ok"] is False

        other_res = client.post(
            "/api/complaints",
            data={
                "category": "other",
                "custom_category": "Open Manhole",
                "severity": "5",
                "description": "Uncovered manhole near school gate",
                "lat": "18.5210",
                "lng": "73.8570",
            },
        )
        assert other_res.status_code == 201
        assert other_res.json()["data"]["category"] == "other:open manhole"
