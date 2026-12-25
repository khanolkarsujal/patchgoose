from __future__ import annotations

import math
from datetime import datetime, timezone
from typing import Any

ALLOWED_CATEGORIES: tuple[str, ...] = (
    "potholes",
    "garbage",
    "broken_streetlights",
    "water_leaks",
    "drainage_flooding",
    "broken_sidewalks",
    "traffic_signals",
    "illegal_dumping",
    "other",
)

CATEGORY_LABELS: dict[str, str] = {
    "potholes": "Potholes",
    "garbage": "Garbage",
    "broken_streetlights": "Broken Streetlights",
    "water_leaks": "Water Leaks",
    "drainage_flooding": "Drainage / Flooding",
    "broken_sidewalks": "Broken Sidewalks",
    "traffic_signals": "Traffic Signals",
    "illegal_dumping": "Illegal Dumping",
    "other": "Other",
}

ALLOWED_STATUSES: tuple[str, ...] = (
    "Open",
    "Assigned",
    "Awaiting verification",
    "Closed",
)

ALLOWED_TRANSITIONS: dict[str, tuple[str, ...]] = {
    "Open": ("Assigned",),
    "Assigned": ("Awaiting verification",),
    "Awaiting verification": ("Closed", "Open"),
    "Closed": (),
}

DUPLICATE_RADIUS_M: float = 50.0
VERIFY_RADIUS_M: float = 100.0
MAX_PHOTO_BYTES: int = 5 * 1024 * 1024
ALLOWED_PHOTO_TYPES: dict[str, str] = {
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/png": ".png",
}


def validate_category(category: str, custom_category: str | None = None) -> str:
    cleaned = category.strip().lower()
    if cleaned.startswith("other:"):
        custom_part = cleaned.split(":", 1)[1].strip()
        if not custom_part:
            raise ValueError("Please enter a custom category name.")
        if len(custom_part) > 40:
            raise ValueError("Custom category must be 40 characters or fewer.")
        return f"other:{custom_part}"
    if cleaned == "other":
        custom_part = (custom_category or "").strip().lower()
        if not custom_part:
            raise ValueError("Please enter a custom category name for 'Other'.")
        if len(custom_part) > 40:
            raise ValueError("Custom category must be 40 characters or fewer.")
        return f"other:{custom_part}"
    if cleaned not in ALLOWED_CATEGORIES:
        raise ValueError(
            f"Invalid category '{category}'. Allowed: {', '.join(ALLOWED_CATEGORIES)}"
        )
    return cleaned


def validate_severity(severity: int) -> int:
    if not isinstance(severity, int) or isinstance(severity, bool):
        raise ValueError("Severity must be an integer between 1 and 5.")
    if severity < 1 or severity > 5:
        raise ValueError("Severity must be between 1 and 5.")
    return severity


def validate_coordinates(lat: float, lng: float) -> tuple[float, float]:
    if not (-90.0 <= lat <= 90.0) or math.isnan(lat):
        raise ValueError("Latitude must be between -90 and 90.")
    if not (-180.0 <= lng <= 180.0) or math.isnan(lng):
        raise ValueError("Longitude must be between -180 and 180.")
    return float(lat), float(lng)


def validate_photo(content_type: str | None, size_bytes: int) -> str:
    ctype = (content_type or "").strip().lower()
    if ctype not in ALLOWED_PHOTO_TYPES:
        raise ValueError("Only JPEG or PNG photos are allowed.")
    if size_bytes <= 0:
        raise ValueError("Photo file is empty.")
    if size_bytes > MAX_PHOTO_BYTES:
        raise ValueError("Photo must be 5 MB or smaller.")
    return ALLOWED_PHOTO_TYPES[ctype]


def haversine_meters(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    earth_radius_m = 6_371_000.0
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    d_phi = math.radians(lat2 - lat1)
    d_lambda = math.radians(lng2 - lng1)

    a = (
        math.sin(d_phi / 2.0) ** 2
        + math.cos(phi1) * math.cos(phi2) * math.sin(d_lambda / 2.0) ** 2
    )
    c = 2.0 * math.atan2(math.sqrt(a), math.sqrt(1.0 - a))
    return earth_radius_m * c


def find_nearby_duplicate(
    complaints: list[dict[str, Any]],
    category: str,
    lat: float,
    lng: float,
    radius_m: float = DUPLICATE_RADIUS_M,
    custom_category: str | None = None,
) -> dict[str, Any] | None:
    target_category = validate_category(category, custom_category)
    t_lat, t_lng = validate_coordinates(lat, lng)

    closest: dict[str, Any] | None = None
    closest_dist = float("inf")

    for item in complaints:
        if item.get("status") == "Closed":
            continue
        if item.get("category") != target_category:
            continue
        dist = haversine_meters(t_lat, t_lng, float(item["lat"]), float(item["lng"]))
        if dist <= radius_m and dist < closest_dist:
            closest_dist = dist
            closest = {**item, "distance_m": round(dist, 1)}

    return closest


def compute_honk_breakdown(
    severity: int,
    supporters: int,
    reopens: int,
    created_at: str,
    now: datetime | None = None,
) -> dict[str, int]:
    current = now or datetime.now(timezone.utc)
    created = datetime.fromisoformat(created_at)
    if created.tzinfo is None:
        created = created.replace(tzinfo=timezone.utc)
    days_open = max(0, (current - created).days)

    severity_points = severity * 10
    supporter_points = supporters * 5
    reopen_points = reopens * 15
    total = severity_points + supporter_points + reopen_points + days_open

    return {
        "total": total,
        "severity_points": severity_points,
        "supporter_points": supporter_points,
        "reopen_points": reopen_points,
        "days_open": days_open,
    }


def can_transition(current_status: str, new_status: str) -> bool:
    return new_status in ALLOWED_TRANSITIONS.get(current_status, ())


def validate_verification_eligibility(
    status: str,
    complaint_lat: float,
    complaint_lng: float,
    user_lat: float,
    user_lng: float,
    max_distance_m: float = VERIFY_RADIUS_M,
) -> float:
    if status != "Awaiting verification":
        raise ValueError("Complaint is not awaiting verification.")
    u_lat, u_lng = validate_coordinates(user_lat, user_lng)
    distance = haversine_meters(complaint_lat, complaint_lng, u_lat, u_lng)
    if distance > max_distance_m:
        raise ValueError(
            f"You must be within {int(max_distance_m)} m of the complaint to verify "
            f"(currently {round(distance, 1)} m away)."
        )
    return round(distance, 1)
