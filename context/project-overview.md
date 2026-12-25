# Patchgoose

## Overview

Patchgoose is a secure, multilingual web app for reporting and verifying civic problems (potholes, garbage, broken streetlights, water leaks). A complaint is not closed when an official says it is done. It closes only when someone physically at the location confirms the fix.

## Goals

1. A citizen can file a report with photo, category, severity, and confirmed map pin in under 1 minute, in English, Hindi, or Marathi.
2. A nearby open report of the same category is offered for support instead of a duplicate (within 50 m).
3. No complaint can reach "Closed" without an on-site "Fixed" verification (within 100 m).
4. Administrative actions, uploads, GPS verifications, citizen privacy, and encrypted backups are enforced server-side.

## Core User Flow

1. Citizen opens the site, chooses a language (English / हिन्दी / मराठी), and sees the Google Map of open complaints.
2. Citizen adds a photo, category, severity (1–5), description, and confirmed pin (via GPS, Places search, or manual selection).
3. If an open complaint of the same category is within 50 m, the citizen can support it instead.
4. Authorised Department Admin assigns the complaint to a department/personnel and uploads an "after" photo. Status transitions: `Open` → `Assigned` → `Awaiting verification`.
5. A person or Verifier within 100 m compares both photos and taps "Fixed" or "Still broken".
6. "Fixed" closes it. "Still broken" reopens it (`Open`) with a higher Honk Level.

## Features

### Citizen

- Interactive Google Map with category-specific pins, complaint cards, detail view, directions link, support button, verify buttons, and status timeline.
- Privacy notice and EXIF stripping on all uploaded photos.

### Admin & RBAC

- Secure login (Argon2id + HttpOnly session cookies) with roles: `Citizen`, `Department Admin`, `Verifier`, `Super Admin`.
- Queue sorted by Honk Level with score breakdown, statistics, department assignment, after-photo upload, verification history, audit logs, and user/department management.

## Scope

### In Scope

- Citizen reporting, support, verification, and multilingual UI (EN/HI/MR).
- Google Maps integration (Maps JS, Places, Geocoding, Directions, optional Traffic layer).
- Ten security controls: Argon2id auth, RBAC, rate limiting, GPS spoofing checks, secure image upload, SQLi protection, duplicate/anomaly detection, audit logging, citizen privacy, encrypted backups.

### Out of Scope

- Citizen account registration requirement for submitting reports.
- Automatic AI classification or auto-rejection of reports.
- Native mobile apps or external government ERP integration.

## Success Criteria

1. Complete lifecycle: Report → Duplicate Detection → Support → Assign → After Photo → Awaiting verification → Still broken → Reopen → Assign again → Fixed → Closed.
2. Server enforces 50 m duplicate radius, 100 m verification radius, RBAC, rate limits, and image sanitization.
3. Every complaint shows its exact Honk Level breakdown: `(S × 10) + (U × 5) + (R × 15) + D`.
4. English, Hindi, and Marathi interfaces work seamlessly on 360 px mobile and desktop.
5. Encrypted database + photo backups can be verified and restored.
