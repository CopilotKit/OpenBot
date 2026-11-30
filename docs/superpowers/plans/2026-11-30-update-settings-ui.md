# Desktop update settings implementation plan

> **For agentic workers:** Execute this approved frontend slice in an isolated checkout. The desktop controller supplies the trusted capability and update state.

**Goal:** Give desktop users one update dialog and a release-channel setting with explicit preview confirmation.

**Architecture:** Existing native update commands remain compatible. Additive settings commands expose the native channel and eligible channels. A shared UI controller keeps checks and installation actions alive when a dialog closes or a route changes.

**Tech Stack:** React, TanStack Query/Router, existing Base UI primitives, Bun tests.

## Approved behavior

Settings adds Updates under OpenBot, available only inside Desktop. Its Release channel row opens a separate page. Stable is the default. Nightly snapshots main each night; Dev follows successful main builds continuously. Native eligibility and available channels decide visibility, never an account email supplied by the page.

Selecting a preview explains extreme instability, changes that never reach Stable, broken startup, and delayed return to Stable. Enable opens a second blocking dialog with the safe action initially focused. Cancel or Escape preserves the channel. Confirmation sends the acknowledgement to native code.

The update dialog shows checking, up-to-date, availability, release notes, byte progress, native verification/installation/restart phases, and errors. Closing it preserves the operation. Runtime progress is shown only when native code reports it; this frontend does not invent completion after restart.

## Tasks

- [x] Add shared channel types, native settings query/mutation, command registry, and fail-closed older-shell behavior.
- [x] Add a shared dialog controller, global host, and wire check/update entry points.
- [x] Add Updates and Release channel pages using PageShell/PageRows and existing primitives.
- [x] Add workbench defaults and preview scenarios using native capability fixtures.
- [x] Test preview confirmation/cancellation/eligibility and dialog checking/progress/reopening. Run typecheck, formatter, relevant tests, and build.

## Integration limits

The frontend consumes native publisher eligibility and configured channel feeds. It cannot grant preview access from a page email. Production preview channels stay unavailable until trusted entitlement provisioning and signed publication are configured.

Native progress currently ends at desktop restart. This slice does not claim persisted post-restart runtime completion. Setup uses the native fallback until its renderer supports the shared modal. Automatic background downloads have no new editable preference in this slice.

## Snapshot reconciliation

New native status exposes `availableVersion` independently of dismissed banner visibility. The dialog uses that field to retire a withdrawn manual offer and only falls back to notes/readiness from the same release identity.

Older shells cannot distinguish a dismissed offer from a withdrawn offer while both answer `version: null`. A later null retires a checked release that native polling previously displayed. A manually checked, already-dismissed release keeps its matching metadata until another explicit check or an observed native offer supersedes it. The new native field removes this ambiguity for current shells.
