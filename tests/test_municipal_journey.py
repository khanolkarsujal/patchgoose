from __future__ import annotations

import io
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image

import auth
import db
import main
import security


def _img_bytes(color: tuple[int, int, int] = (180, 70, 25)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (64, 64), color=color).save(buf, format="PNG")
    return buf.getvalue()


def test_complete_five_role_municipal_journey(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    test_db = str(tmp_path / "municipal.db")
    monkeypatch.setenv("PATCHGOOSE_DB", test_db)
    monkeypatch.setenv("COOKIE_SECURE", "false")
    monkeypatch.setenv("BOOTSTRAP_ADMIN_USERNAME", "superadmin")
    monkeypatch.setenv("BOOTSTRAP_ADMIN_PASSWORD", "SuperAdmin!2026")
    monkeypatch.setattr(main, "UPLOADS_DIR", tmp_path / "uploads")
    monkeypatch.setattr(main, "BACKUPS_DIR", tmp_path / "backups")
    (tmp_path / "uploads").mkdir(exist_ok=True)
    security.rate_limiter.reset()

    db.init_db(test_db)
    db.seed_default_departments(test_db)
    auth.bootstrap_admin_from_env(test_db)

    with TestClient(main.app) as client:
        # 1. Super Admin creates Municipal Corporation Admin, Department Officer (dept 4), Field Verifier
        assert client.post(
            "/api/auth/login",
            json={"username": "superadmin", "password": "SuperAdmin!2026", "expected_role": "Super Admin"},
        ).status_code == 200

        muni_res = client.post(
            "/api/admin/users",
            json={
                "username": "muni_admin",
                "password": "MuniAdmin!2026",
                "role": "Municipal Corporation Admin",
                "full_name": "Municipal Commissioner",
            },
        )
        assert muni_res.status_code == 201

        officer_res = client.post(
            "/api/admin/users",
            json={
                "username": "water_officer",
                "password": "WaterOfficer!2026",
                "role": "Department Officer",
                "department_id": 4,
            },
        )
        assert officer_res.status_code == 201

        verifier_res = client.post(
            "/api/admin/users",
            json={
                "username": "field_ver1",
                "password": "Verifier!2026",
                "role": "Field Verifier",
            },
        )
        assert verifier_res.status_code == 201
        client.post("/api/auth/logout")

        # 2. Citizen registers (cannot escalate role; role always forced to Citizen)
        reg_res = client.post(
            "/api/auth/register",
            json={
                "username": "aarav_citizen",
                "password": "CitizenPass!2026",
                "full_name": "Aarav Kulkarni",
                "email": "aarav@example.org",
            },
        )
        assert reg_res.status_code == 201
        assert reg_res.json()["data"]["user"]["role"] == "Citizen"

        # Citizen cannot access admin queue or log in as Super Admin
        assert client.get("/api/admin/complaints").status_code == 403
        client.post("/api/auth/logout")
        mismatch = client.post(
            "/api/auth/login",
            json={
                "username": "aarav_citizen",
                "password": "CitizenPass!2026",
                "expected_role": "Super Admin",
            },
        )
        assert mismatch.status_code == 403

        # Citizen logs in properly and submits a Drainage complaint
        assert client.post(
            "/api/auth/login",
            json={
                "username": "aarav_citizen",
                "password": "CitizenPass!2026",
                "expected_role": "Citizen",
            },
        ).status_code == 200

        comp_res = client.post(
            "/api/complaints",
            data={
                "title": "Blocked stormwater drain near Ward 5",
                "category": "drainage",
                "severity": "5",
                "description": "Overflowing storm drain flooding footpath",
                "lat": "18.5210",
                "lng": "73.8570",
                "address_text": "JM Road, Ward 5, Pune",
                "capture_source": "live_camera",
            },
            files={"photo": ("drain.png", _img_bytes((30, 120, 150)), "image/png")},
        )
        assert comp_res.status_code == 201
        cid = comp_res.json()["data"]["id"]

        # Citizen sees complaint in My Complaints & Live Civic Map feed
        mine = client.get("/api/complaints", params={"mine": "true"})
        assert mine.status_code == 200
        matched = [c for c in mine.json()["data"] if c["id"] == cid]
        assert matched and matched[0]["reported_by"] == "Aarav Kulkarni"

        cmap = client.get("/api/map/complaints", params={"category": "drainage", "severity": 5})
        assert cmap.status_code == 200
        assert any(c["id"] == cid for c in cmap.json()["data"]["items"])
        client.post("/api/auth/logout")

        # 3. Municipal Corporation Admin assigns complaint to Department 4 (Water & Drainage)
        assert client.post(
            "/api/auth/login",
            json={"username": "muni_admin", "password": "MuniAdmin!2026", "expected_role": "Municipal Corporation Admin"},
        ).status_code == 200

        # Municipal Admin cannot create Super Admin
        assert client.post(
            "/api/admin/users",
            json={"username": "rogue_sa", "password": "Password!2026", "role": "Super Admin"},
        ).status_code == 403

        assign_res = client.post(
            f"/api/admin/complaints/{cid}/assign",
            data={"assignee": "Water Squad B", "department_id": "4"},
        )
        assert assign_res.status_code == 200
        assert assign_res.json()["data"]["status"] == "Assigned"
        assert assign_res.json()["data"]["department_id"] == 4
        client.post("/api/auth/logout")

        # 4. Department Officer views assigned complaint, posts progress + repair evidence -> Awaiting verification
        assert client.post(
            "/api/auth/login",
            json={"username": "water_officer", "password": "WaterOfficer!2026", "expected_role": "Department Officer"},
        ).status_code == 200

        officer_queue = client.get("/api/admin/complaints")
        assert officer_queue.status_code == 200
        assert any(c["id"] == cid for c in officer_queue.json()["data"])

        officer_stats = client.get("/api/admin/stats")
        assert officer_stats.status_code == 200
        st_data = officer_stats.json()["data"]
        assert st_data["scoped"] is not None
        assert st_data["scoped"]["department_id"] == 4
        assert "by_status" in st_data["scoped"]
        assert "by_severity" in st_data["scoped"]
        assert "avg_honk_level" in st_data["scoped"]
        assert isinstance(st_data["scoped"]["top_priority"], list)

        prog_res = client.post(
            f"/api/admin/complaints/{cid}/progress",
            data={"progress_note": "Cleared drain silt and replaced grate", "capture_source": "live_camera"},
            files={"after_photo": ("repaired.png", _img_bytes((40, 180, 90)), "image/png")},
        )
        assert prog_res.status_code == 200
        assert prog_res.json()["data"]["status"] == "Awaiting verification"

        # Officer cannot self-verify
        assert client.post(
            f"/api/complaints/{cid}/verify",
            json={"verdict": "fixed", "lat": 18.5210, "lng": 73.8570},
        ).status_code == 403
        client.post("/api/auth/logout")

        # 5. Field Verifier views Awaiting verification map feed and marks Still Broken first
        assert client.post(
            "/api/auth/login",
            json={"username": "field_ver1", "password": "Verifier!2026", "expected_role": "Field Verifier"},
        ).status_code == 200

        vmap = client.get("/api/map/complaints")
        assert vmap.status_code == 200
        assert all(c["status"] == "Awaiting verification" for c in vmap.json()["data"]["items"])

        reopen_res = client.post(
            f"/api/complaints/{cid}/verify",
            data={
                "verdict": "still_broken",
                "lat": "18.5210",
                "lng": "73.8570",
                "accuracy_m": "10",
                "capture_source": "live_camera",
            },
            files={"evidence_photo": ("still_broken.png", _img_bytes((190, 40, 40)), "image/png")},
        )
        assert reopen_res.status_code == 200
        assert reopen_res.json()["data"]["status"] == "Open"
        assert reopen_res.json()["data"]["reopen_count"] == 1
        assert reopen_res.json()["data"]["verify_evidence_photo"] is not None
        client.post("/api/auth/logout")

        # 6. Officer re-assigns / uploads second after photo -> Field Verifier marks Fixed -> Closed
        client.post(
            "/api/auth/login",
            json={"username": "water_officer", "password": "WaterOfficer!2026"},
        )
        client.post(
            f"/api/admin/complaints/{cid}/assign",
            data={"assignee": "Water Squad B", "capture_source": "live_camera"},
            files={"after_photo": ("repaired2.png", _img_bytes((20, 200, 110)), "image/png")},
        )
        client.post("/api/auth/logout")

        client.post(
            "/api/auth/login",
            json={"username": "field_ver1", "password": "Verifier!2026"},
        )
        close_res = client.post(
            f"/api/complaints/{cid}/verify",
            json={"verdict": "fixed", "lat": 18.5210, "lng": 73.8570, "accuracy_m": 10.0},
        )
        assert close_res.status_code == 200
        assert close_res.json()["data"]["status"] == "Closed"

        ver_stats = client.get("/api/admin/stats")
        assert ver_stats.status_code == 200
        v_data = ver_stats.json()["data"]
        assert v_data["accepted_verifications"] >= 2
        assert len(v_data["recent_verifications"]) >= 2
        client.post("/api/auth/logout")

        # 7. Citizen checks notifications & resets own password
        client.post(
            "/api/auth/login",
            json={"username": "aarav_citizen", "password": "CitizenPass!2026"},
        )
        notifs = client.get("/api/notifications")
        assert notifs.status_code == 200
        assert len(notifs.json()["data"]) >= 3

        pw_res = client.post(
            "/api/auth/reset-password",
            json={"current_password": "CitizenPass!2026", "new_password": "NewCitizen!2026"},
        )
        assert pw_res.status_code == 200
