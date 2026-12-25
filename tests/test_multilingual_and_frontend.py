from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import db
import main
import security

LANG_DIR = Path(__file__).resolve().parent.parent / "static" / "languages"
STATIC_DIR = Path(__file__).resolve().parent.parent / "static"


def test_translation_files_complete_and_consistent() -> None:
    en = json.loads((LANG_DIR / "en.json").read_text(encoding="utf-8"))
    hi = json.loads((LANG_DIR / "hi.json").read_text(encoding="utf-8"))
    mr = json.loads((LANG_DIR / "mr.json").read_text(encoding="utf-8"))

    en_keys = set(en.keys())
    assert en_keys == set(hi.keys()), f"Hindi key mismatch: {en_keys ^ set(hi.keys())}"
    assert en_keys == set(mr.keys()), f"Marathi key mismatch: {en_keys ^ set(mr.keys())}"

    for key in en_keys:
        assert isinstance(en[key], str) and en[key].strip()
        assert isinstance(hi[key], str) and hi[key].strip()
        assert isinstance(mr[key], str) and mr[key].strip()


def test_no_unsafe_innerhtml_in_frontend_scripts() -> None:
    for js_file in ("app.js", "admin.js", "i18n.js", "maps.js", "map-page.js", "motion.js"):
        source = (STATIC_DIR / js_file).read_text(encoding="utf-8")
        assert "innerHTML" not in source, f"Found innerHTML in {js_file}"


def test_civic_image_assets_present() -> None:
    img_dir = STATIC_DIR / "images"
    for fname in (
        "hero-civic-street.jpg",
        "role-citizen.jpg",
        "role-officer.jpg",
        "role-admin.jpg",
        "role-verifier.jpg",
        "cat-water_leaks.jpg",
        "cat-potholes.jpg",
        "cat-garbage.jpg",
        "cat-broken_streetlights.jpg",
        "cat-drainage.jpg",
        "cat-other.jpg",
        "profile-municipal.jpg",
        "ATTRIBUTION.md",
    ):
        path = img_dir / fname
        assert path.exists() and path.stat().st_size > 0, f"Missing asset {fname}"


def test_pages_assets_and_multilingual_description_preservation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    test_db = str(tmp_path / "web.db")
    monkeypatch.setenv("PATCHGOOSE_DB", test_db)
    monkeypatch.setenv("COOKIE_SECURE", "false")
    monkeypatch.setenv("GOOGLE_MAPS_API_KEY", "")
    monkeypatch.setattr(main, "UPLOADS_DIR", tmp_path / "uploads")
    (tmp_path / "uploads").mkdir(exist_ok=True)
    security.rate_limiter.reset()
    db.init_db(test_db)

    with TestClient(main.app) as client:
        for path in (
            "/",
            "/admin",
            "/map",
            "/static/styles.css",
            "/static/i18n.js",
            "/static/maps.js",
            "/static/map-page.js",
            "/static/app.js",
            "/static/admin.js",
            "/static/motion.js",
            "/static/languages/en.json",
            "/static/languages/hi.json",
            "/static/languages/mr.json",
            "/static/images/hero-civic-street.jpg",
        ):
            res = client.get(path)
            assert res.status_code == 200, f"Failed GET {path}"
            assert res.headers.get("X-Content-Type-Options") == "nosniff"
            assert res.headers.get("X-Frame-Options") == "DENY"

        cfg = client.get("/api/config/public")
        assert cfg.status_code == 200
        cfg_data = cfg.json()["data"]
        assert cfg_data["duplicate_radius_m"] == 50.0
        assert cfg_data["verify_radius_m"] == 100.0
        assert "drainage" in cfg_data["categories"]
        assert "other" in cfg_data["categories"]

        marathi_desc = "मुख्य चौकाजवळ मोठा खड्डा आहे आणि पाणी साचले आहे."
        res = client.post(
            "/api/complaints",
            data={
                "title": "मुख्य चौकात मोठा खड्डा",
                "category": "potholes",
                "severity": "4",
                "description": marathi_desc,
                "lat": "18.5204",
                "lng": "73.8567",
            },
        )
        assert res.status_code == 201
        assert res.json()["data"]["description"] == marathi_desc
