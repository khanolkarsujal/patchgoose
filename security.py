from __future__ import annotations

import hashlib
import hmac
import math
import threading
import time
import uuid
from collections import defaultdict, deque
from dataclasses import dataclass
from datetime import datetime, timezone
from difflib import SequenceMatcher
from io import BytesIO
from pathlib import Path
from typing import Any

from PIL import Image, ImageOps, UnidentifiedImageError

import rules

PNG_MAGIC = b"\x89PNG\r\n\x1a\n"
JPEG_MAGIC = b"\xff\xd8\xff"
WEBM_MAGIC = b"\x1a\x45\xdf\xa3"

ALLOWED_VIDEO_TYPES: dict[str, str] = {
    "video/webm": ".webm",
    "video/mp4": ".mp4",
}

# EXIF tag IDs that indicate a physical camera (Make, Model, DateTimeOriginal).
_CAMERA_EXIF_TAGS = (0x010F, 0x0110, 0x9003)

# Reject polyglot/script payloads embedded inside uploaded files.
_SUSPICIOUS_PATTERNS = (
    b"<?php",
    b"<script",
    b"#!/bin/",
    b"#!/usr/bin/",
)

# Restrict Pillow image bomb threshold to a safe limit.
Image.MAX_IMAGE_PIXELS = 4096 * 4096


@dataclass(frozen=True)
class ProcessedImage:
    clean_bytes: bytes
    extension: str
    content_type: str
    width: int
    height: int
    dhash: str
    has_camera_exif: bool = False


@dataclass(frozen=True)
class ProcessedVideo:
    clean_bytes: bytes
    extension: str
    content_type: str


def _detect_magic_format(raw_bytes: bytes) -> str | None:
    if raw_bytes.startswith(PNG_MAGIC):
        return "PNG"
    if raw_bytes.startswith(JPEG_MAGIC):
        return "JPEG"
    return None


def compute_dhash(img: Image.Image) -> str:
    """Compute a 64-bit difference perceptual hash (16 hex chars) for an image."""
    gray = img.convert("L").resize((9, 8), Image.Resampling.LANCZOS)
    pixels = gray.tobytes()
    bits = 0
    bit_index = 0
    for row in range(8):
        offset = row * 9
        for col in range(8):
            if pixels[offset + col] > pixels[offset + col + 1]:
                bits |= 1 << bit_index
            bit_index += 1
    return f"{bits:016x}"


def hamming_distance_hex(hash_a: str | None, hash_b: str | None) -> int | None:
    if not hash_a or not hash_b:
        return None
    try:
        return (int(hash_a, 16) ^ int(hash_b, 16)).bit_count()
    except ValueError:
        return None


def sanitize_and_validate_image(
    raw_bytes: bytes,
    declared_content_type: str | None,
    max_bytes: int = rules.MAX_PHOTO_BYTES,
    max_dimension_px: int = 4096,
    require_camera: bool = False,
    capture_source: str | None = None,
) -> ProcessedImage:
    """Validate image signature, camera provenance, decode, strip EXIF, re-encode, and compute dHash."""
    if not raw_bytes:
        raise ValueError("Photo file is empty.")
    if len(raw_bytes) > max_bytes:
        raise ValueError("Photo must be 5 MB or smaller.")

    magic_fmt = _detect_magic_format(raw_bytes)
    if magic_fmt is None:
        raise ValueError("Invalid image signature. Only JPEG and PNG files are allowed.")

    ctype = (declared_content_type or "").strip().lower()
    if ctype:
        if ctype not in rules.ALLOWED_PHOTO_TYPES:
            raise ValueError("Only JPEG or PNG photos are allowed.")
        if magic_fmt == "PNG" and ctype != "image/png":
            raise ValueError("Image signature does not match declared PNG content type.")
        if magic_fmt == "JPEG" and ctype not in ("image/jpeg", "image/jpg"):
            raise ValueError("Image signature does not match declared JPEG content type.")

    lowered = raw_bytes.lower()
    for pat in _SUSPICIOUS_PATTERNS:
        if pat in lowered:
            raise ValueError("Uploaded file failed security scan.")

    try:
        with Image.open(BytesIO(raw_bytes)) as probe:
            probe.verify()
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError) as exc:
        raise ValueError("Corrupted or invalid image file.") from exc

    try:
        with Image.open(BytesIO(raw_bytes)) as decoded:
            actual_fmt = (decoded.format or "").upper()
            if actual_fmt != magic_fmt:
                raise ValueError("Decoded image format mismatch.")

            raw_exif = decoded.getexif()
            has_camera_exif = any(tag in raw_exif and bool(raw_exif.get(tag)) for tag in _CAMERA_EXIF_TAGS)
            is_live_camera = (capture_source or "").strip().lower() == "live_camera"
            if require_camera and not (is_live_camera or has_camera_exif):
                raise ValueError(
                    "Security policy: only live camera captures or original camera photos are accepted."
                )

            # Apply EXIF orientation before stripping all EXIF metadata.
            oriented = ImageOps.exif_transpose(decoded)
            width, height = oriented.size
            if width < 1 or height < 1:
                raise ValueError("Image dimensions are invalid.")
            if width > max_dimension_px or height > max_dimension_px:
                raise ValueError(
                    f"Image dimensions exceed {max_dimension_px}x{max_dimension_px} px."
                )

            out = BytesIO()
            if magic_fmt == "PNG":
                clean = oriented.convert("RGBA") if oriented.mode in ("RGBA", "LA", "P") else oriented.convert("RGB")
                # Creating a fresh image from raw pixel bytes drops all EXIF/text chunks.
                stripped = Image.frombytes(clean.mode, clean.size, clean.tobytes())
                stripped.save(out, format="PNG", optimize=True)
                ext = ".png"
                out_ctype = "image/png"
                phash = compute_dhash(stripped)
            else:
                clean = oriented.convert("RGB")
                stripped = Image.frombytes("RGB", clean.size, clean.tobytes())
                stripped.save(out, format="JPEG", quality=88, optimize=True)
                ext = ".jpg"
                out_ctype = "image/jpeg"
                phash = compute_dhash(stripped)
    except ValueError:
        raise
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError) as exc:
        raise ValueError("Unable to decode uploaded image.") from exc

    return ProcessedImage(
        clean_bytes=out.getvalue(),
        extension=ext,
        content_type=out_ctype,
        width=width,
        height=height,
        dhash=phash,
        has_camera_exif=has_camera_exif,
    )


def _detect_video_signature(raw_bytes: bytes) -> str | None:
    if raw_bytes.startswith(WEBM_MAGIC):
        return "WEBM"
    if len(raw_bytes) >= 12 and raw_bytes[4:8] == b"ftyp":
        return "MP4"
    return None


def sanitize_and_validate_video(
    raw_bytes: bytes,
    declared_content_type: str | None,
    max_bytes: int = 15 * 1024 * 1024,
    require_camera: bool = False,
    capture_source: str | None = None,
) -> ProcessedVideo:
    """Validate live camera video container signature, size, and payload safety."""
    if not raw_bytes:
        raise ValueError("Video file is empty.")
    if len(raw_bytes) > max_bytes:
        raise ValueError("Video must be 15 MB or smaller.")

    if require_camera and (capture_source or "").strip().lower() != "live_camera":
        raise ValueError("Security policy: only live camera video recordings are accepted.")

    sig = _detect_video_signature(raw_bytes)
    if sig is None:
        raise ValueError("Invalid video signature. Only WebM or MP4 camera recordings are allowed.")

    base_ctype = (declared_content_type or "").split(";")[0].strip().lower()
    if base_ctype:
        if base_ctype not in ALLOWED_VIDEO_TYPES:
            raise ValueError("Only WebM or MP4 video recordings are allowed.")
        if sig == "WEBM" and base_ctype != "video/webm":
            raise ValueError("Video signature does not match declared WebM content type.")
        if sig == "MP4" and base_ctype != "video/mp4":
            raise ValueError("Video signature does not match declared MP4 content type.")

    lowered = raw_bytes[:65536].lower()
    for pat in _SUSPICIOUS_PATTERNS:
        if pat in lowered:
            raise ValueError("Uploaded video failed security scan.")

    ext = ".webm" if sig == "WEBM" else ".mp4"
    out_ctype = "video/webm" if sig == "WEBM" else "video/mp4"
    return ProcessedVideo(clean_bytes=raw_bytes, extension=ext, content_type=out_ctype)


def save_safe_video(uploads_dir: Path, processed: ProcessedVideo) -> str:
    """Persist validated camera video bytes with a random UUID filename."""
    resolved_root = uploads_dir.resolve()
    resolved_root.mkdir(parents=True, exist_ok=True)
    filename = f"{uuid.uuid4().hex}{processed.extension}"
    dest = (resolved_root / filename).resolve()
    if dest.parent != resolved_root:
        raise ValueError("Invalid upload path.")
    dest.write_bytes(processed.clean_bytes)
    return f"/uploads/{filename}"


def save_safe_image(uploads_dir: Path, processed: ProcessedImage) -> str:
    """Persist sanitized image bytes outside executable dirs with a UUID filename."""
    resolved_root = uploads_dir.resolve()
    resolved_root.mkdir(parents=True, exist_ok=True)
    filename = f"{uuid.uuid4().hex}{processed.extension}"
    dest = (resolved_root / filename).resolve()
    if dest.parent != resolved_root:
        raise ValueError("Invalid upload path.")
    dest.write_bytes(processed.clean_bytes)
    return f"/uploads/{filename}"


def hash_identifier(value: str, secret: str) -> str:
    """Hash client identifiers or IP addresses with HMAC-SHA256 for privacy."""
    return hmac.new(
        secret.encode("utf-8"),
        value.strip().encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()


def mask_ip_address(ip: str | None) -> str:
    """Mask an IPv4/IPv6 address for safer administrative display."""
    if not ip:
        return "unknown"
    raw = ip.strip()
    if "." in raw:
        parts = raw.split(".")
        if len(parts) == 4:
            return f"{parts[0]}.{parts[1]}.{parts[2]}.xxx"
    if ":" in raw:
        parts = raw.split(":")
        return ":".join(parts[:3]) + ":xxxx"
    return "masked"


class SlidingWindowRateLimiter:
    """Thread-safe in-memory sliding-window rate limiter (Redis-swappable interface)."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._buckets: dict[str, deque[float]] = defaultdict(deque)

    def check(self, scope: str, client_key: str, limit: int, window_sec: int) -> tuple[bool, int]:
        if limit <= 0 or window_sec <= 0:
            return True, 0
        now = time.monotonic()
        cutoff = now - window_sec
        bucket_key = f"{scope}:{client_key}"
        with self._lock:
            q = self._buckets[bucket_key]
            while q and q[0] <= cutoff:
                q.popleft()
            if len(q) >= limit:
                retry_after = max(1, int(math.ceil(q[0] + window_sec - now)))
                return False, retry_after
            q.append(now)
            return True, 0

    def reset(self) -> None:
        with self._lock:
            self._buckets.clear()


rate_limiter = SlidingWindowRateLimiter()


def validate_gps_metadata(
    lat: float,
    lng: float,
    accuracy_m: float | None,
    client_timestamp: str | None,
    max_accuracy_m: float = 150.0,
    max_age_sec: int = 300,
    now: datetime | None = None,
) -> tuple[float, float, list[str]]:
    """Validate coordinate bounds, reported GPS accuracy, and timestamp freshness."""
    v_lat, v_lng = rules.validate_coordinates(lat, lng)
    flags: list[str] = []

    if accuracy_m is not None:
        if math.isnan(accuracy_m) or accuracy_m < 0:
            raise ValueError("Location accuracy must be non-negative.")
        if accuracy_m > max_accuracy_m:
            raise ValueError(
                f"GPS accuracy ({round(accuracy_m, 1)} m) is too coarse; must be <= {int(max_accuracy_m)} m."
            )
        if accuracy_m == 0.0:
            flags.append("zero_reported_accuracy")

    if client_timestamp:
        try:
            parsed = datetime.fromisoformat(client_timestamp.replace("Z", "+00:00"))
        except ValueError as exc:
            raise ValueError("Invalid location timestamp format.") from exc
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        current = now or datetime.now(timezone.utc)
        age_sec = (current - parsed).total_seconds()
        if age_sec > max_age_sec:
            raise ValueError("Location reading is stale. Refresh your GPS location and try again.")
        if age_sec < -60:
            raise ValueError("Location timestamp is invalid (in the future).")

    return v_lat, v_lng, flags


def detect_gps_velocity_anomaly(
    recent_attempts: list[dict[str, Any]],
    new_lat: float,
    new_lng: float,
    now: datetime | None = None,
) -> list[str]:
    """Flag physically implausible location jumps or rapid repeated attempts."""
    flags: list[str] = []
    if not recent_attempts:
        return flags

    current = now or datetime.now(timezone.utc)
    if len(recent_attempts) >= 5:
        flags.append("repeated_verification_attempts")

    latest = recent_attempts[0]
    try:
        prev_ts = datetime.fromisoformat(str(latest["server_timestamp"]).replace("Z", "+00:00"))
        if prev_ts.tzinfo is None:
            prev_ts = prev_ts.replace(tzinfo=timezone.utc)
        dt_sec = max(1.0, (current - prev_ts).total_seconds())
        dist_m = rules.haversine_meters(
            float(latest["lat"]),
            float(latest["lng"]),
            new_lat,
            new_lng,
        )
        if dt_sec <= 120 and (dist_m / dt_sec) > 50.0 and dist_m > 500.0:
            flags.append("implausible_location_jump")
    except (KeyError, ValueError, TypeError):
        pass

    return flags


def description_similarity(text_a: str, text_b: str) -> float:
    """Compute similarity score [0.0, 1.0] between two descriptions."""
    norm_a = " ".join(text_a.lower().split())
    norm_b = " ".join(text_b.lower().split())
    if not norm_a or not norm_b:
        return 0.0
    seq_ratio = SequenceMatcher(None, norm_a, norm_b).ratio()
    words_a = set(norm_a.split())
    words_b = set(norm_b.split())
    jaccard = len(words_a & words_b) / max(1, len(words_a | words_b))
    return max(seq_ratio, jaccard)


def assess_suspicious_report(
    existing_complaints: list[dict[str, Any]],
    category: str,
    description: str,
    lat: float,
    lng: float,
    photo_dhash: str | None,
    recent_from_browser: int,
) -> list[str]:
    """Flag potential duplicate/spam patterns without auto-rejecting citizen reports."""
    flags: list[str] = []
    if recent_from_browser >= 3:
        flags.append("high_reporting_frequency")

    for item in existing_complaints:
        if item.get("status") == "Closed":
            continue
        dist = rules.haversine_meters(lat, lng, float(item["lat"]), float(item["lng"]))
        if item.get("category") == category and dist <= rules.DUPLICATE_RADIUS_M:
            flags.append("near_existing_open_complaint")

        if dist <= 200.0 and description_similarity(description, str(item.get("description", ""))) >= 0.78:
            flags.append("similar_description_nearby")

        existing_hash = item.get("before_photo_phash")
        hdist = hamming_distance_hex(photo_dhash, existing_hash)
        if hdist is not None:
            if hdist == 0:
                flags.append("identical_photo_hash")
            elif hdist <= 6:
                flags.append("visually_similar_photo")

    # Preserve order while deduplicating flags.
    return list(dict.fromkeys(flags))
