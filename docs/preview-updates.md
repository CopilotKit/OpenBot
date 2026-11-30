# Nightly and Dev update publication

This is the publication foundation for the proposed desktop update channels. It does not enable preview delivery in production.

| Channel | Source | Cadence |
| --- | --- | --- |
| Stable | Reviewed releases | Existing release process |
| Nightly | A successful CI push to main | One candidate each night |
| Dev | A successful CI push to main | Each main push after its exact CI passes |

Nightly and Dev both follow main. Both can be extremely unstable. Their features and behavior can disappear or never reach Stable. The Settings flow explains this, and enabling either channel requires a second, blocking confirmation. Publication does not grant a client permission to use a preview channel.

## What this change implements

`preview-build.yml` creates candidate images and internal installers from one exact source commit. Nightly selects a successful main CI run. Dev starts on a trusted main push and waits up to one hour for CI to pass for that exact pushed SHA. If CI fails, is canceled, or never completes within the bound, no candidate is selected. A prior successful SHA cannot substitute for the current fix. A pull request's workflow run is never an eligible source. The workflow records `preview-candidate.json`, reuses the existing image and desktop builders, and leaves Stable Latest alone.

These candidate installers are ordinary internal build artifacts. They are not signed updates, and their creation never changes a channel feed.

`preview-signed-build.ts` provides the explicit packaging bridge. It validates the candidate's identity, compiled updater configuration, signing key presence, and exact runtime manifest before calling the existing OS signing builder. It pins the runtime by digest and produces updater archives. It does not provision an OS signing certificate or bypass a signing environment's required reviewers.

`preview-publish.yml` promotes an already assembled, signed prerelease. Its protected job validates metadata, every required platform, runtime image consistency, the source archive checksum, and each updater signature. It advances only the selected preview feed. No step invokes the Stable Latest promotion scripts.

## Build and feed identity

Preview preparation extends the existing internal version scheme with a numeric channel rank:

```text
1.2.4-internal.4821.0.g123456789abc
```

Nightly uses rank `0`; Dev uses rank `1`. For example, Dev at the same commit is `1.2.4-internal.4821.1.g123456789abc`. Both channels therefore have distinct app versions and immutable release tags, even when they select the same commit. The numeric commit count precedes the rank and orders builds across both channels. A later Nightly with count 4822 is newer than Dev with count 4821. A channel name or a timestamp in SemVer build metadata does not establish ordering. A candidate from a release-candidate branch is refused by this foundation. Ordinary internal builds retain their existing version scheme. A legacy `internal.N.gSHA` build sorts above a channel-ranked build at the same count. Initial preview adoption must use a newer source sequence; relabeling a legacy build does not make it an upgrade.

`preview-candidate.json` records:

```json
{
  "schemaVersion": 1,
  "channel": "nightly",
  "version": "1.2.4-internal.4821.0.g123456789abc",
  "sourceSha": "123456789abc123456789abc123456789abc1234",
  "sequence": 4821,
  "repository": "CopilotKit/OpenBot"
}
```

The example is illustrative. The full source commit must agree with the version's short commit and the actual immutable release tag.

Each published preview belongs to its own immutable tag, `v<version>`. Its desktop artifacts, source archive, `container-images.json`, `release-manifest.json`, `preview-candidate.json`, and `latest.json` updater feed containing signed-artifact entries belong to that release. Release metadata must describe that exact commit and channel. The release manifest retains the existing compatibility and migration contract. This foundation does not weaken `release-policy.json` or generate new compatibility claims.

The mutable channel pointers are separate GitHub prereleases:

```text
https://github.com/<repository>/releases/download/updates-nightly/latest.json
https://github.com/<repository>/releases/download/updates-dev/latest.json
```

Their feed uses Tauri's existing `version`, `notes`, `pub_date`, and `platforms` fields. An additional `preview` field records the channel and source identity. Only these three platforms are accepted by the publisher: `darwin-aarch64`, `darwin-x86_64`, and `windows-x86_64`.

The pointer changes after all immutable artifacts exist and every updater signature verifies against the public key in the trusted checkout's signing overlay. A failed verification changes nothing remotely. A failed or older run cannot replace a newer pointer. Publication also requires the previous source commit to be an ancestor of the candidate. Republishing the identical feed is a no-op.

The workflow serializes publishers per channel. Before replacing `latest.json`, the publisher saves immutable `publication-v<full-version>.json` checkpoints for the previous and intended feeds on the channel release. GitHub's asset replacement deletes the old asset before uploading its replacement. If that upload fails, the publisher restores the previous feed when possible. The intended checkpoint remains as a high-water mark because a failed request can have an ambiguous server outcome. A later run cannot publish an older identity, even after restoration.

An existing channel release with a missing or corrupt `latest.json` always fails closed. It is never treated as a new channel. An initial bootstrap whose upload fails also requires operator recovery. The desktop controller must retain its last successful answer and retry a failed read. This is not an atomic CDN pointer swap.

### Recover a missing feed

Only an operator restores a channel whose feed is missing or corrupt. Inspect the release's immutable `publication-v<full-version>.json` assets and the failed run. Identify the highest validated intended version, with the expected channel, repository, source ancestry, and signed artifacts. Restore those exact checkpoint bytes as `latest.json` on that channel release. Then retry the same candidate or a newer one through the protected workflow.

Do not restore a lower checkpoint to bypass an intended higher publication. Do not delete checkpoints or reinitialize an existing pointer. An empty channel release without a validated checkpoint requires investigation of the failed bootstrap before an operator repairs it. The normal publisher does not guess a previous identity.

## Signed preview packaging

Prepare the internal build identity with the existing version script, from the full source history. Obtain its exact image manifest from the candidate run. Use a protected signing environment for the following command:

```sh
bun desktop/scripts/desktop-version.ts internal
bun desktop/scripts/preview-version.ts nightly
bun desktop/scripts/preview-signed-build.ts darwin arm64 \
  src-tauri/tauri.macos-signing.conf.json /absolute/path/container-images.json
```

Use `darwin x64` for the Intel Mac build. Use `win32 x64` with `src-tauri/tauri.windows-signing.conf.json` for Windows. The existing signing builder bundles the Intelligence CLI when its overlay is present.

Required configuration:

| Setting | Meaning |
| --- | --- |
| `OPENBOT_UPDATE_BUILD_CHANNEL` | Exactly `nightly` or `dev` |
| `OPENBOT_NIGHTLY_UPDATE_ENDPOINT` | Compiled, credential-free HTTPS Nightly feed |
| `OPENBOT_DEV_UPDATE_ENDPOINT` | Compiled, credential-free HTTPS Dev feed |
| `TAURI_SIGNING_PRIVATE_KEY` | Protected updater signing key, inherited through the environment |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Updater key password, when applicable |
| Existing OS signing settings | Developer ID/notarization on Mac; Authenticode on Windows |

Run `preview-version.ts dev` when packaging Dev instead. That step keeps `build-version.json`, Tauri's version overlay, and the Mac plist on the same full app version; numeric OS version fields stay unchanged. The reusable candidate installer workflow runs the same step through its optional `preview_channel` input. The endpoint for the selected build channel is mandatory. The signing overlay's public key and Stable endpoints remain intact. Downloaded metadata cannot replace the compiled key or choose another endpoint. The wrapper sets `OPENBOT_PINNED_DEPLOYMENT` to the validated image manifest. It never prints the private signing key.

## Activation and remaining integration

Both workflows are inactive unless maintainers explicitly set their repository variables:

- `PREVIEW_CHANNEL_BUILDS_ENABLED=true` permits candidate creation.
- `PREVIEW_CHANNEL_PUBLISH_ENABLED=true` permits the protected publication workflow.

Before enabling publication, maintainers must create the `preview-publishing` environment with required reviewers and a deployment rule allowing only `main`. Existing signing environments retain their own protections. The publisher accepts dispatches from main only, checks out that workflow commit, and never runs code from the candidate release as publication code.

The following work still separates this foundation from automatic delivery:

- Connect protected OS signing and notarization to complete preview release assembly. Include the source archive, runtime image lists, and reviewed compatibility metadata.
- Configure signed preview packaging with the compiled channel designation and feed endpoints. Test native installation and relaunch on disposable Mac and Windows installations.
- Integrate a trusted verified-email entitlement with the native controller. An email displayed by a client is not permission to use a preview feed.
- Connect the completed signing pipeline to feed publication after required checks. The current promotion workflow is explicit and protected; no background process signs or publishes previews automatically.

A failed Nightly run leaves the previous successful Nightly available. Returning to Stable changes which future releases the client follows. It must not downgrade a database that a preview already migrated.

## Workflow security and validation

The candidate workflow uses ordinary pushes to main, the nightly schedule, or an explicit main dispatch. It does not use `workflow_run` or another privileged cross-workflow trigger. Checked-out workflow source is pinned to the triggering main SHA. All candidate and publication activation settings remain off by default.

Same-repository calls use GitHub's dedicated `$/.github/workflows/...` syntax, which GitHub introduced in July 2026. Current GitHub documentation and zizmor's `self-repository` audit require this form. Older actionlint releases can reject it despite current platform support. A syntax compatibility check can normalize only these references to `./` in memory for the legacy linter; actual shipped source must pass current zizmor without suppressing the audit. References: [GitHub workflow syntax](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax) and [zizmor self-repository audit](https://docs.zizmor.sh/audits/#self-repository).

## Checks

```sh
bun test scripts/preview-release.test.ts scripts/preview-workflows.test.ts desktop/scripts/preview-signed-build.test.ts desktop/scripts/preview-version.test.ts scripts/publish-preview.test.ts scripts/wait-preview-ci.test.ts
```

These tests cover identity, platform completeness, feed isolation, stale publication refusal, signature-verifier refusal, and packaging configuration. Actual signatures and a live signed replacement require protected credentials and disposable installed apps. No real preview release was signed, published, or installed while implementing this foundation.
