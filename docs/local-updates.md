# Explicit local updates

`bun scripts/update.ts local check|plan|apply` updates a known source checkout at an explicit maintenance boundary. It preserves the checkout root, customer files, Compose project and volume identities. Regular startup does not discover or install a newer release.

The first supported layout is a clean Git checkout whose exact HEAD matches its accepted `.openbot-release.json`. Fetch and accept the candidate source commit before applying it. An unknown/non-Git installation, dirty tracked source, committed divergence from the accepted distribution, non-fast-forward target, or target changes to customer paths is refused. Use `scripts/integrate-upstream.ts` to create a separate integration candidate; review/build that distribution's release first. The updater never merges arbitrary upstream changes into production.

## Trust and preparation

Keep the distribution policy separately from downloaded metadata, for example `customer-update-policy.json`:

```json
{"distributionId":"acme.openbot","repository":"acme/openbot","channel":"stable"}
```

Obtain the candidate `release-manifest.json` and its approved SHA-256 from your release approval process. Verify publisher provenance using the configured repository before trusting that checksum. A checksum downloaded with untrusted content does not authenticate its publisher. The command requires the expected metadata hash, checks distribution identity/compatibility, and uses the exact source commit already present in Git. It does not download arbitrary archive URLs.

For initial adoption, an operator must verify the accepted manifest against actual checkout HEAD, running artifacts, configuration/API versions and available Intelligence capabilities before recording `.openbot-release.json`. There is no automatic guess or forced baseline adoption. The existing database migration-history/advisory-lock guards remain authoritative.

```bash
bun scripts/update.ts local plan \
  --root /srv/openbot --topology image \
  --policy /srv/customer-update-policy.json \
  --candidate /srv/approved/release-manifest.json \
  --candidate-sha256 "$APPROVED_MANIFEST_SHA256" \
  --backup-dir /srv/openbot-backups
```

Use `apply` with the same arguments plus `--acknowledge-interruption` after accepting the plan. An incompatible plan exits with code 2; execution errors exit with code 1. `check` is an alias for the read-only plan. Extra customer directories can be declared with repeated `--customer-path` arguments. External Intelligence capabilities may be supplied using repeated `--intelligence-capability`; absent those arguments, the accepted manifest's previously required capabilities form the baseline.

## Execution and topology

**Two limits, in 1.3.2 and in this release:**

- **Image topology needs `COMPOSE_PROFILES=openbot` in `.env`.** The server is in that Compose profile, and the updater reads the Compose file without naming it. Without the line the plan refuses with "Compose overrides do not resolve the server's services to the accepted candidate image", and nothing is stopped.
- **Host topology does not complete.** `--topology host` ends with "Candidate did not become ready within the configured deadline": it asks the server for `/release` from this machine, and the server in its container answers that only from inside the container. If `scripts/start.sh` starts your OpenBot, update the checkout instead:

  ```sh
  git fetch --tags
  git checkout vX.Y.Z
  bash scripts/start.sh
  ```

  Your data stays where it is ([Deployment](deployment.md) has the same steps). If you already ran `--topology host` and `scripts/start.sh` now refuses to start, run `bash scripts/stop.sh`, move `.openbot-update-journal.json` out of the folder, and run `bash scripts/start.sh`.

Image topology first pulls the release's exact image digests through the candidate's own Compose file, with `IMAGE_PULL_POLICY=missing` (Compose skips any service whose policy is `never`), and confirms each digest is in the engine. A failed or partial pull refuses before anything is stopped. It then stops only the selected Compose project's server (and its worker, when the installed Compose file uses one), preserves the database/computer/profile/workspace volumes, creates a custom-format PostgreSQL backup and validates its table of contents, advances source with `git merge --ff-only`, and starts only the server with `--no-build`, which applies its own migrations as it starts. A candidate whose Compose file uses a `migrate` service (a release up to 1.0.3) is migrated first with `up --no-build --no-deps --exit-code-from migrate`, where the migration container’s exit code is authoritative and its diagnostics remain available (`run --no-build` is not a supported Compose command), and its `worker` is started with the server. A Compose file says its server does that work on one top-level line, `x-openbot-scheduled-work: server`, read from the file's own text; one without the line uses whichever of `worker` and `migrate` it defines. Each file is asked only for the services it uses, and once the file in place uses neither, the containers the previous release made for them are removed, by this Compose project and those two services, with no volume touched. It verifies `/health`, every `/release` identity field (read from inside the server container, because `/release` answers only a caller on the server's own machine) and running image references before recording acceptance. No `down --volumes`, broad process kill, new keys, migration restamping or state-directory move occurs. The shared computer (`agent-computer`) and the supervisor, where the installation runs them, are pulled with the server's images before anything stops and started with the server, so all three hold the same tokens and networks; Compose makes each again only when its settings changed, and their volumes are kept. The database container is made again too, on its own volume, when its definition in the Compose file changed: after the backup is validated and before the server starts. If it does not come back, the updater restores the previous source commit and starts the previous release's database and server again, and the update can be applied again later. The supervisor replaces a per-Bot computer still holding an old token the next time it is asked for it, keeping that computer's volumes.

Image topology refuses, before anything stops, a candidate whose server would run with `COMPUTER_TOKEN` (or, where it calls a supervisor, `SUPERVISOR_TOKEN`) empty or set to the fixed value earlier releases published. The Compose file no longer falls back to one, and the updater writes no keys, so set each in `.env` to a long random value of its own (`openssl rand -hex 32`) and plan the update again.

An image update gives a bundled database that still has the password `openbot` one of its own, kept in `.env` as `POSTGRES_PASSWORD`. The updater of 1.3.2 or earlier does not, so after an update it applied, run `bun --no-env-file scripts/update.ts local database-password` once ([The database's password](configuration.md#the-databases-password)). `scripts/start.sh` does it at every start. If an override gives the server a login other than `openbot`, both change the login `openbot` too. The command ends with an error, and `scripts/start.sh` says so, when `openbot` still opens the database with that password. An image update does not report it, so run the command after one if you have such an override.

Host topology does not complete today (see the limits above). What it does up to that point: it requires this installation's app, API and routine worker already stopped. It refuses occupied app/API ports and this installation’s running routine worker. On macOS/Linux, startup and update checks scope worker discovery to the checkout’s working directory, so a known worker in another installation can remain active. Unknown worker ownership is refused. It then creates/validates a PostgreSQL backup, advances source, runs `bun install --frozen-lockfile`, and `scripts/start.sh`, which runs the server from the OpenBot server image at the tag the advanced tree's `backend-images.env` names; the server applies its migrations as it starts. A tree whose Compose file uses a `migrate` service has it run first. It passes candidate `OPENBOT_BUILD_*` identity without rewriting `.env`. Ordinary host restarts load the accepted identity. Host ownership checks require macOS/Linux `lsof` and `pgrep`; host updates on Windows are refused.

Both modes require Docker Compose and PostgreSQL backup tools. A bundled Compose database uses `pg_dump`/`pg_restore` inside its existing PostgreSQL container, in host topology too when the installed Compose file publishes no database port and `DATABASE_URL` still names the bundled database at `POSTGRES_PORT` on this machine. Host/external database backups require host `pg_dump` and `pg_restore` with connectivity, and `pg_dump` refuses a server newer than itself, so the host tools must be at least the server's major version (the bundled Compose database is PostgreSQL 17). libpq reads a connection URI only as a `dbname` argument, never from `PGDATABASE`, so `DATABASE_URL` is split into `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, `PGDATABASE` and the libpq variable for each query option it carries. The password travels in the environment, never in a command argument. A URL with several hosts, or with a query option libpq has no variable for, is refused at plan time. The backup directory and files are private, and the database dump is streamed rather than decoded as text.

For an image database URL targeting the `postgres` service, preflight requires its database/user to match that service's `POSTGRES_DB`/`POSTGRES_USER`, port 5432, and no URI query overrides. A different database on the same host is refused before any service is stopped; it requires a reviewed backup path rather than a backup of the container's default database. Connection credentials are never printed or added to visible command arguments by this check.

The target Compose file is resolved with the original project directory/name and existing customer override. Changes to existing volume names, mount identities, computer namespace, tenant path, database identity or preserved customer paths require explicit integration. Custom `COMPOSE_FILE`/`COMPOSE_ENV_FILES` layouts are refused. This adapter supports Docker Compose; it does not select or migrate a desktop's Podman engine. Docker's selected context must already point to the installation's engine.

No step is killed on a timer: a pull, backup, migration, install or startup runs to its end, because one cut off partway is worse than one that takes long. `--timeout` bounds only the readiness wait.

The accepted source remains pinned in Git. `docker compose restart` retains existing accepted container images; recreating image-mode services manually must also use the accepted manifest's digest overrides. The tool does not rewrite customer `.env` image settings or change the behavior of an arbitrary bare `docker compose up`.

## Interrupted operations and recovery

The updater takes `.openbot-update.lock`, writes `.openbot-update-journal.json` before lifecycle changes, and retains previous/candidate source archives, the prior manifest, customer-state archive, database dump and its checksum in an operation-specific backup directory. `local status --root /srv/openbot` reads the journal. The operation lock survives process interruption; inspect it before manually removing a stale lock.

After migration begins, failure never automatically resets source or restores SQL. The accepted manifest remains unchanged, owned candidate services are stopped, and the journal records `recovery-required`. Normal `scripts/start.sh` is blocked by any unaccepted journal; only the matching active update operation may enter its startup phase. A kill/engine failure is retained in recovery diagnostics.

Before durable mutation, restore/restart the accepted source only after verifying HEAD and backup match the journal. After potential schema mutation, decide whether previous code is compatible with the resulting schema; otherwise restore a matching database/configuration/key backup or perform forward recovery under operator control. Archive the failed journal and clear a stale lock only after that decision and verification. Removing a journal is not database recovery.

These commands implement lifecycle execution and tested failure boundaries. A populated previous-release database migration/restore rehearsal and the signed-in browser-plus-graph user workflow are separate deployment acceptance checks. Active runs may be interrupted after acknowledgement; a generalized run-drain API and automatic backup restoration are not implemented.
