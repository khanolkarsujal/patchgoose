# Patchgoose

## Overview

Patchgoose is a web app for reporting civic problems (potholes, garbage, broken streetlights, water leaks). A complaint is not closed when an official says it is done. It closes only when someone at the location confirms the fix. Built as a prototype for VishwaNova 2.0.

## Goals

1. A citizen can file a report with photo, category, severity and map pin in under 1 minute.
2. A nearby open report of the same category is offered for support instead of a duplicate.
3. No complaint can reach "Closed" without an on-site "Fixed" verification.

## Core User Flow

1. Citizen opens the site and sees the map of open complaints.
2. Citizen adds a photo, category, severity (1-5), description and pin.
3. If an open complaint of the same category is within 50 m, the citizen can support it instead.
4. Admin assigns the complaint and uploads an "after" photo. Status: Awaiting verification.
5. A person within 100 m compares both photos and taps "Fixed" or "Still broken".
6. "Fixed" closes it. "Still broken" reopens it with a higher honk level.

## Features

### Citizen

- Report form (with expanded civic categories + custom "Other", AI-assisted description writer via Gemini API, and Indian multi-language UI), map, complaint detail page, support button, verify buttons.
- Status timeline for each complaint.

### Admin

- List sorted by honk level with its score breakdown.
- Assign to a person or department, upload "after" photo.

## Scope

### In Scope

- Citizen page, admin page, duplicate check, honk level, verification, labelled sample data.

### Out of Scope

- User accounts, AI classification, notifications, mobile app, government system integration.

## Success Criteria

1. The full flow report → duplicate → assign → "Still broken" → reopen → "Fixed" works on a laptop.
2. The server rejects verification from more than 100 m away.
3. Every complaint shows how its honk level was calculated.
