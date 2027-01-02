# Local browser tests

On macOS, run browser-free checks with `bun test --no-env-file`. For an offline browser
fixture, run one Git-tracked test file and one exact test title from the repository root.

```sh
bun --no-env-file scripts/local-browser/run.ts app/tests/browser-bundle.test.ts chromium \
  "a browser test's bundle > holds what loads at once, and leaves what loads on a press to its own chunk"
```

Use `webkit` for cases whose lane supports it. The runner chooses the Desktop working directory
from the browser lane. Use the full name shown in Bun's output, including each ` > ` separator.
A missing or skipped case fails the command. Keep changes local and in draft while testing.
Batch before pushing, and mark ready only when authorized. Ready CI validates the same head
and keeps requiring the selected checks.

Docker Desktop on macOS or the system Docker and Buildx on Linux must be installed and running.
The runner atomically takes `/tmp/openbot-browser-<uid>/run.lock` before setup. Worktrees
share that default for the same user. Set `LOCAL_BROWSER_LOCK` to an absolute path when
coordinating the slot with other repositories.
If another run owns it, wait for that run to finish. If cleanup cannot be verified, the lock and
the run’s private Docker config are retained for recovery. The image uses the pinned Playwright image,
the checksum-verified Bun used by CI, and frozen dependencies with install scripts disabled.
Guest execution uses one Bun worker, zero retries, a nonroot user, 2 CPUs, 4 GiB of RAM,
and a 150-second time limit. The private Docker client uses the local daemon. It receives no
host credentials, browser profiles, or helper search path. The guest gets a source snapshot
and disposable storage, with no host mounts or external network. Bun starts with
`--no-env-file` and passes that setting to child Bun invocations through `BUN_OPTIONS`.
The container root is read-only. Docker may fetch public dependencies while building the image.

Desktop Workbench browser fixtures are unavailable in this runner. To enable them, the offline
app fixture must render `/connections` in the same-origin frame with a visible heading or button
after navigation. The guest reached the route but did not produce that target, so navigation and
comment coverage remains unverified.

Use this boundary for direct browser binaries, Playwright CLI and MCP, browser scripts,
and nested launchers. The runner covers offline fixture tests. Native Safari, Tauri, live
service or account sign-in, interactive screenshots, and the date-bomb clock container workflow
need separate authorized environments. The renderer crash fixture that asserts retry behavior
still belongs in CI. On macOS, the browser-capable Learning setup, workbench screenshot commands,
and browser-based asset generators refuse to start. A Docker failure ends the test command.
