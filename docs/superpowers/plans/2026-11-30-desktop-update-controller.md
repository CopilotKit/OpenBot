# Desktop update controller implementation plan

**Goal:** Add a safe native settings boundary and observable update stages without changing released bridge commands.

**Architecture:** Native code owns channel persistence, approved feeds, progress and selected target. The existing signed updater remains the only installer. Preview eligibility fails closed: the current account API supplies email without verification, so it cannot authorize publisher previews.

**Tech stack:** Rust, Tauri 2, serde, semver, existing signed updater.

- [x] Add `update_channels.rs` with stable/nightly/dev channel values, HTTPS compiled feed validation, availability derived from entitlement and feed configuration, explicit risk acknowledgement, and atomic preference persistence. Cover untrusted identity, missing feeds, malformed saved preferences and refusal preserving preferences.
- [x] Add the `update_settings` and `set_update_channel` native page commands and permissions; retain existing commands and response meanings. Configure no live preview endpoints by default.
- [x] Extend existing offer snapshots with notes and truthful phases. Keep the last valid offer on check failure, clear progress on install error, and freeze the approved install target across fallback feed reads.
- [x] Route native menu checks to the custom modal only when the current app advertises a handler; otherwise retain the native dialog for older apps.
- [x] Run formatting, focused Rust tests and bridge registry checks. Document that publisher identity verification, preview signing/feed publication, and platform replacement need further integration before preview delivery is enabled.

No database, API schema, or migration policy changes are required by this foundation.
