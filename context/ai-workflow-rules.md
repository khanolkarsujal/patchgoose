# AI Workflow Rules

## Approach

Build Patchgoose in small steps from these context files. They define what to build, how to build it and current progress. Do not invent behaviour.

## Scoping Rules

- One feature unit at a time.
- Small, testable changes.
- Do not mix backend rules and visual styling in one step.

## When to Split Work

Split a step if it combines:

- UI changes and database changes.
- More than one unrelated API route.
- Behaviour not defined in these files.

If a change cannot be tested quickly, split it.

## Handling Missing Requirements

- Do not add features outside `project-overview.md`.
- Add unclear points to Open Questions in `progress-tracker.md`.
- Ask before guessing.

## Protected Files

- Third-party library files.
- `.env` and any real keys.

## Keeping Docs in Sync

Update the matching context file when architecture, storage, code conventions or scope change.

## Before Moving to the Next Unit

1. The unit works end to end.
2. No invariant in `architecture.md` is broken.
3. `progress-tracker.md` is updated.
4. `uvicorn main:app` starts and the page loads without console errors.
