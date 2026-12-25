from __future__ import annotations

import os
import secrets
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent
load_dotenv(BASE_DIR / ".env")

# Ephemeral fallback secret per process when SESSION_SECRET is unset in dev/test.
_EPHEMERAL_SESSION_SECRET = secrets.token_urlsafe(32)


def _env_int(name: str, default: int) -> int:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        return int(raw)
    except ValueError:
        return default


def _env_float(name: str, default: float) -> float:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        return float(raw)
    except ValueError:
        return default


def _env_bool(name: str, default: bool) -> bool:
    raw = os.environ.get(name, "").strip().lower()
    if not raw:
        return default
    if raw in ("1", "true", "yes", "on"):
        return True
    if raw in ("0", "false", "no", "off"):
        return False
    return default


@dataclass(frozen=True)
class Settings:
    app_env: str
    db_path: str
    session_secret: str
    session_ttl_minutes: int
    cookie_name: str
    cookie_secure: bool
    cookie_samesite: str
    bootstrap_admin_username: str
    bootstrap_admin_password: str
    backup_encryption_key: str
    google_maps_api_key: str
    rate_limit_login_max: int
    rate_limit_login_window_sec: int
    rate_limit_report_max: int
    rate_limit_report_window_sec: int
    rate_limit_verify_max: int
    rate_limit_verify_window_sec: int
    rate_limit_support_max: int
    rate_limit_support_window_sec: int
    rate_limit_general_max: int
    rate_limit_general_window_sec: int
    verify_max_accuracy_m: float
    verify_max_timestamp_age_sec: int
    max_photo_bytes: int
    max_photo_dimension_px: int
    max_video_bytes: int
    require_camera_only: bool
    data_retention_days: int
    default_lat: float
    default_lng: float


def _default_db_path() -> str:
    explicit = (os.environ.get("PATCHGOOSE_DB") or os.environ.get("DB_PATH") or "").strip()
    if explicit:
        return explicit
    vol = os.environ.get("RAILWAY_VOLUME_MOUNT_PATH", "").strip()
    if vol:
        return str(Path(vol) / "patchgoose.db")
    return str(BASE_DIR / "patchgoose.db")


def get_settings() -> Settings:
    app_env = os.environ.get("APP_ENV", "development").strip().lower()
    is_prod = app_env == "production"
    session_secret = os.environ.get("SESSION_SECRET", "").strip() or _EPHEMERAL_SESSION_SECRET
    return Settings(
        app_env=app_env,
        db_path=_default_db_path(),
        session_secret=session_secret,
        session_ttl_minutes=_env_int("SESSION_TTL_MINUTES", 480),
        cookie_name="patchgoose_session",
        cookie_secure=_env_bool("COOKIE_SECURE", is_prod),
        cookie_samesite="lax",
        bootstrap_admin_username=os.environ.get("BOOTSTRAP_ADMIN_USERNAME", "").strip(),
        bootstrap_admin_password=os.environ.get("BOOTSTRAP_ADMIN_PASSWORD", ""),
        backup_encryption_key=os.environ.get("BACKUP_ENCRYPTION_KEY", "").strip(),
        google_maps_api_key=os.environ.get("GOOGLE_MAPS_API_KEY", "").strip(),
        rate_limit_login_max=_env_int("RATE_LIMIT_LOGIN_MAX", 5),
        rate_limit_login_window_sec=_env_int("RATE_LIMIT_LOGIN_WINDOW_SEC", 900),
        rate_limit_report_max=_env_int("RATE_LIMIT_REPORT_MAX", 5),
        rate_limit_report_window_sec=_env_int("RATE_LIMIT_REPORT_WINDOW_SEC", 3600),
        rate_limit_verify_max=_env_int("RATE_LIMIT_VERIFY_MAX", 10),
        rate_limit_verify_window_sec=_env_int("RATE_LIMIT_VERIFY_WINDOW_SEC", 3600),
        rate_limit_support_max=_env_int("RATE_LIMIT_SUPPORT_MAX", 20),
        rate_limit_support_window_sec=_env_int("RATE_LIMIT_SUPPORT_WINDOW_SEC", 3600),
        rate_limit_general_max=_env_int("RATE_LIMIT_GENERAL_MAX", 60),
        rate_limit_general_window_sec=_env_int("RATE_LIMIT_GENERAL_WINDOW_SEC", 60),
        verify_max_accuracy_m=_env_float("VERIFY_MAX_ACCURACY_M", 150.0),
        verify_max_timestamp_age_sec=_env_int("VERIFY_MAX_TIMESTAMP_AGE_SEC", 300),
        max_photo_bytes=_env_int("MAX_PHOTO_BYTES", 5 * 1024 * 1024),
        max_photo_dimension_px=_env_int("MAX_PHOTO_DIMENSION_PX", 4096),
        max_video_bytes=_env_int("MAX_VIDEO_BYTES", 15 * 1024 * 1024),
        require_camera_only=_env_bool("REQUIRE_CAMERA_ONLY", True),
        data_retention_days=_env_int("DATA_RETENTION_DAYS", 365),
        default_lat=_env_float("DEFAULT_MAP_LAT", 18.5204),
        default_lng=_env_float("DEFAULT_MAP_LNG", 73.8567),
    )
