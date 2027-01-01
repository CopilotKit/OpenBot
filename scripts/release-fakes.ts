/**
 * Stand-ins for `gh` and `curl`, for running the release shell scripts against a pretend
 * repository. Each records its calls, one argument list per line, so a test can say exactly what
 * a script would have done to a release.
 *
 * The pretend repository's Latest release lives in a file: `gh release edit <tag> --latest`
 * moves it, and `gh api repos/<repo>/releases/latest` reads it, answering 404 when it is empty
 * and a server error when it says `error`.
 *
 * The release's assets live in another: `gh release upload` adds each file's name, refusing a name
 * the release already has unless given `--clobber`, as gh does, and
 * `gh release view <tag> --json assets` lists them, one per line, as its `--jq` would. Each upload
 * also keeps the file itself, and `gh release download <tag> --pattern <name> --dir <dir>` gives it
 * back, failing as gh does when no asset has that name.
 *
 * The release carries the regular app on every platform, whatever desktop/release-app.json says,
 * until `app("native")` (scripts/release-app.sh).
 *
 * Every release in the repository, each with its asset names, lives in a third:
 * `gh api --paginate repos/<repo>/releases?per_page=100` serves it in the REST API's shape and
 * applies `--jq`, and `gh release delete-asset <tag> <name>` removes one, failing when that release
 * has no such asset.
 *
 * Branches live in a fourth: `gh api repos/<repo>/git/matching-refs/heads/<prefix>` lists those that
 * start with the prefix, one ref a line, as its `--jq '.[].ref'` would.
 *
 * Whether the release is a draft lives in a fifth, and the fake treats a draft as GitHub does
 * (docs.github.com/en/rest/releases/releases, and gh's own release lookup):
 * - only a token with push access finds a draft by its tag (`gh release view`, `gh release
 *   download`); any other gets gh's "release not found". GH_TOKEN `read-only` is such a token;
 * - files upload to a draft as to any release;
 * - `releases/latest` is never a draft: `gh release edit <tag> --latest` moves Latest only when
 *   the release is published by then, in the same edit (`--draft=false`) or before;
 * - `gh release edit <tag> --draft=false` publishes it, and `gh release view --json isDraft` says
 *   which it is. Every publish is recorded with what the release held at that moment.
 * Each latest.json upload is recorded the same way, with the asset names the release had just
 * before it, so a test can say the feed never went up before what it names.
 */
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const GH = `#!/usr/bin/env bash
printf '%s\\n' "gh $*" >> "$FAKE_LOG"
if [ "$1" = api ] && [[ "$2" == repos/*/releases/latest ]]; then
  latest="$(cat "$FAKE_STATE/latest")"
  if [ -z "$latest" ]; then
    echo '{"message":"Not Found"}'
    echo 'gh: Not Found (HTTP 404)' >&2
    exit 1
  fi
  if [ "$latest" = error ]; then
    echo 'gh: Server Error (HTTP 502)' >&2
    exit 1
  fi
  echo "$latest"
  exit 0
fi
if [ "$1" = api ] && [[ "$2" == repos/*/git/matching-refs/heads/* ]]; then
  if [ -f "$FAKE_STATE/fail-refs" ]; then
    echo 'gh: Server Error (HTTP 502)' >&2
    exit 1
  fi
  prefix="refs/heads/\${2#repos/*/git/matching-refs/heads/}"
  grep -F "$prefix" "$FAKE_STATE/refs" || true
  exit 0
fi
if [ "$1" = api ] && [ "$2" = --paginate ] && [[ "$3" == "repos/"*"/releases?per_page=100" ]]; then
  filter=""
  prev=""
  for arg in "$@"; do
    if [ "$prev" = --jq ]; then filter="$arg"; fi
    prev="$arg"
  done
  jq -c 'map({tag_name: .tag, assets: (.assets | map({name: .}))})' "$FAKE_STATE/releases.json" |
    jq -c "\${filter:-.}"
  exit 0
fi
if [ "$1 $2" = "release delete-asset" ]; then
  if [ -f "$FAKE_STATE/fail-deletes" ]; then
    echo "gh: Server Error (HTTP 502)" >&2
    exit 1
  fi
  if ! jq -e --arg tag "$3" --arg name "$4" \\
    'any(.[]; .tag == $tag and (.assets | index($name)) != null)' "$FAKE_STATE/releases.json" > /dev/null; then
    echo "asset $4 not found in release $3" >&2
    exit 1
  fi
  jq --arg tag "$3" --arg name "$4" \\
    'map(if .tag == $tag then .assets |= map(select(. != $name)) else . end)' \\
    "$FAKE_STATE/releases.json" > "$FAKE_STATE/releases.next" &&
    mv "$FAKE_STATE/releases.next" "$FAKE_STATE/releases.json"
  exit 0
fi
if [ "$1 $2" = "release view" ] || [ "$1 $2" = "release download" ]; then
  if [ "$(cat "$FAKE_STATE/draft")" = true ] && [ "\${GH_TOKEN:-}" = read-only ]; then
    echo "release not found" >&2
    exit 1
  fi
fi
if [ "$1 $2" = "release edit" ]; then
  for arg in "$@"; do
    if [ "$arg" = --draft=false ]; then
      printf 'false' > "$FAKE_STATE/draft"
      printf '%s\\n' "$3 $(sort -u "$FAKE_STATE/assets" | paste -sd, -)" >> "$FAKE_STATE/publishes"
    fi
  done
  for arg in "$@"; do
    # GitHub never makes a draft Latest: "Drafts and prereleases cannot be set as latest".
    if [ "$arg" = --latest ] && [ "$(cat "$FAKE_STATE/draft")" = false ]; then
      printf '%s' "$3" > "$FAKE_STATE/latest"
    fi
  done
fi
if [ "$1 $2" = "release upload" ]; then
  shift 3
  clobber=false
  files=()
  while [ "$#" -gt 0 ]; do
    case "$1" in
      -R) shift ;;
      --clobber) clobber=true ;;
      --*) ;;
      *) files+=("$1") ;;
    esac
    shift
  done
  # As gh does: without --clobber, a name the release already has fails the whole upload before
  # anything is sent. A name in race/ is attached by another run just before this one looks.
  for file in "\${files[@]}"; do
    name="$(basename "$file")"
    if [ -f "$FAKE_STATE/fail/$name" ]; then
      echo "gh: Server Error (HTTP 502)" >&2
      exit 1
    fi
    if [ -f "$FAKE_STATE/race/$name" ]; then
      mv "$FAKE_STATE/race/$name" "$FAKE_STATE/files/$name"
      echo "$name" >> "$FAKE_STATE/assets"
    fi
    if [ "$clobber" = false ] && grep -qxF "$name" "$FAKE_STATE/assets"; then
      echo "asset under the same name already exists: [$name]" >&2
      exit 1
    fi
  done
  for file in "\${files[@]}"; do
    if [ "$(basename "$file")" = latest.json ]; then
      printf '%s\\n' "$(sort -u "$FAKE_STATE/assets" | paste -sd, -)" >> "$FAKE_STATE/feed-uploads"
    fi
  done
  for file in "\${files[@]}"; do
    basename "$file" >> "$FAKE_STATE/assets"
    cp "$file" "$FAKE_STATE/files/$(basename "$file")"
  done
fi
if [ "$1 $2" = "release download" ]; then
  pattern=""
  dir="."
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --pattern) pattern="$2"; shift ;;
      --dir) dir="$2"; shift ;;
    esac
    shift
  done
  if [ ! -f "$FAKE_STATE/files/$pattern" ]; then
    echo 'no assets match the file pattern' >&2
    exit 1
  fi
  mkdir -p "$dir"
  cp "$FAKE_STATE/files/$pattern" "$dir/$pattern"
fi
if [ "$1 $2" = "release view" ] && [[ " $* " == *" --json assets "* ]]; then
  if [[ "$*" == *".digest"* ]]; then
    # scripts/release-sums.sh's own --jq: each asset's SHA-256, as GitHub reports it, and its name.
    sort -u "$FAKE_STATE/assets" | while IFS= read -r name; do
      echo "$(shasum -a 256 "$FAKE_STATE/files/$name" | cut -d ' ' -f 1)  $name"
    done
  else
    sort -u "$FAKE_STATE/assets"
  fi
fi
if [ "$1 $2" = "release view" ] && [[ " $* " == *" --json isDraft "* ]]; then
  cat "$FAKE_STATE/draft"
  echo
fi
exit 0
`;

const CURL = `#!/usr/bin/env bash
printf '%s\\n' "curl $*" >> "$FAKE_LOG"
out=""
while [ "$#" -gt 0 ]; do
  if [ "$1" = -o ]; then out="$2"; shift; fi
  shift
done
latest="$(cat "$FAKE_STATE/latest")"
feed="$FAKE_STATE/feed-$latest.json"
if [ -n "$latest" ] && [ -f "$feed" ]; then cp "$feed" "$out"; exit 0; fi
# With no feed set for it, the Latest release serves the latest.json uploaded to it.
if [ -n "$latest" ] && [ -f "$FAKE_STATE/files/latest.json" ]; then
  cp "$FAKE_STATE/files/latest.json" "$out"
  exit 0
fi
exit 22
`;

export type FakeRepo = {
  dir: string;
  env: Record<string, string>;
  /** Every gh and curl call so far, one per line. */
  calls(): string[];
  latest(): string;
  /**
   * What `releases/latest/download/latest.json` serves while `tag` is Latest. Without one, it
   * serves the latest.json uploaded to the release.
   */
  feed(tag: string, json: unknown): void;
  /** Names already on the release, as an earlier run or the other signing run left them. */
  attach(...names: string[]): void;
  /** A file already on the release, with what it holds. */
  attachFile(name: string, content: string): void;
  /**
   * Another run, such as a signing run, attaches `name` holding `content` the moment the next upload
   * of that name looks at the release: after the caller read the release, before its upload lands.
   */
  race(name: string, content: string): void;
  /** Every upload of `name` fails, as a server error would fail it. */
  failUpload(name: string): void;
  /** What the release holds under `name`, as the last upload of it left it. */
  file(name: string): string;
  assets(): string[];
  /** Every release in the repository and its asset names, newest first, as GitHub lists them. */
  releases(list: { tag: string; assets: string[] }[]): void;
  releaseList(): { tag: string; assets: string[] }[];
  setLatest(tag: string): void;
  /** Every `gh release delete-asset` fails, as a server error would fail it. */
  failDeletes(): void;
  /** A branch in the repository, such as release-hold-latest/v0.4.0, that `git/matching-refs` lists. */
  branch(name: string): void;
  /** The branch `name` deleted, as a person ends a hold. */
  deleteBranch(name: string): void;
  /** Every `git/matching-refs` read fails, as a server error would fail it. */
  failRefs(): void;
  /** Which app the release carries for Apple silicon and Windows (desktop/release-app.json). */
  app(kind: string): void;
  /** Makes the release a draft, as publish-release.yml creates a stable one. */
  draft(): void;
  isDraft(): boolean;
  /** Each publish (`--draft=false`), as "<tag> <asset names on it then, comma-separated>". */
  publishes(): string[];
  /** For each latest.json upload, the asset names the release had just before it. */
  feedUploads(): string[][];
  cleanup(): void;
};

export function fakeRepo(latest: string): FakeRepo {
  const dir = mkdtempSync(join(tmpdir(), "fake-gh-"));
  const bin = join(dir, "bin");
  const state = join(dir, "state");
  mkdirSync(bin);
  mkdirSync(state);
  mkdirSync(join(state, "files"));
  mkdirSync(join(state, "race"));
  mkdirSync(join(state, "fail"));
  writeFileSync(join(bin, "gh"), GH);
  writeFileSync(join(bin, "curl"), CURL);
  chmodSync(join(bin, "gh"), 0o755);
  chmodSync(join(bin, "curl"), 0o755);
  writeFileSync(join(state, "latest"), latest);
  writeFileSync(join(state, "assets"), "");
  writeFileSync(join(state, "releases.json"), "[]");
  writeFileSync(join(state, "refs"), "");
  writeFileSync(join(state, "draft"), "false");
  writeFileSync(join(state, "publishes"), "");
  writeFileSync(join(state, "feed-uploads"), "");
  const appFile = join(state, "release-app.json");
  const app = (kind: string) =>
    writeFileSync(appFile, JSON.stringify({ appleSiliconAndWindows: kind }));
  app("regular");
  const log = join(dir, "calls.log");
  writeFileSync(log, "");
  return {
    dir,
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      FAKE_LOG: log,
      FAKE_STATE: state,
      GITHUB_REPOSITORY: "CopilotKit/OpenBot",
      GH_TOKEN: "fake",
      RELEASE_APP_FILE: appFile,
      // A fake answers the same every time, so scripts/retry.sh tries once here; its retries are
      // held to scripts/ci-downloads.test.ts. The same holds for scripts/gh.sh.
      RETRY_ATTEMPTS: "1",
      GH_ATTEMPTS: "1",
    },
    calls: () => readFileSync(log, "utf8").split("\n").filter(Boolean),
    latest: () => readFileSync(join(state, "latest"), "utf8"),
    feed: (tag, json) =>
      writeFileSync(join(state, `feed-${tag}.json`), JSON.stringify(json)),
    attach: (...names) =>
      writeFileSync(
        join(state, "assets"),
        readFileSync(join(state, "assets"), "utf8") +
          names.map((name) => `${name}\n`).join(""),
      ),
    attachFile: (name, content) => {
      writeFileSync(join(state, "files", name), content);
      writeFileSync(
        join(state, "assets"),
        `${readFileSync(join(state, "assets"), "utf8")}${name}\n`,
      );
    },
    race: (name, content) => writeFileSync(join(state, "race", name), content),
    failUpload: (name) => writeFileSync(join(state, "fail", name), ""),
    file: (name) => readFileSync(join(state, "files", name), "utf8"),
    assets: () =>
      [
        ...new Set(
          readFileSync(join(state, "assets"), "utf8")
            .split("\n")
            .filter(Boolean),
        ),
      ].sort(),
    releases: (list) =>
      writeFileSync(join(state, "releases.json"), JSON.stringify(list)),
    releaseList: () =>
      JSON.parse(readFileSync(join(state, "releases.json"), "utf8")),
    setLatest: (tag) => writeFileSync(join(state, "latest"), tag),
    failDeletes: () => writeFileSync(join(state, "fail-deletes"), ""),
    branch: (name) =>
      writeFileSync(
        join(state, "refs"),
        `${readFileSync(join(state, "refs"), "utf8")}refs/heads/${name}\n`,
      ),
    deleteBranch: (name) =>
      writeFileSync(
        join(state, "refs"),
        readFileSync(join(state, "refs"), "utf8")
          .split("\n")
          .filter((ref) => ref !== "" && ref !== `refs/heads/${name}`)
          .map((ref) => `${ref}\n`)
          .join(""),
      ),
    failRefs: () => writeFileSync(join(state, "fail-refs"), ""),
    app,
    draft: () => writeFileSync(join(state, "draft"), "true"),
    isDraft: () => readFileSync(join(state, "draft"), "utf8") === "true",
    publishes: () =>
      readFileSync(join(state, "publishes"), "utf8")
        .split("\n")
        .filter(Boolean),
    feedUploads: () =>
      readFileSync(join(state, "feed-uploads"), "utf8")
        .split("\n")
        .filter((line, index, all) => index < all.length - 1 || line !== "")
        .map((line) => line.split(",").filter(Boolean)),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

/** Every platform a stable release's latest.json lists (scripts/release-update-feed.sh). */
export const FEED_PLATFORMS = [
  "darwin-aarch64",
  "darwin-x86_64",
  "windows-x86_64",
] as const;

/** A latest.json for `version` listing `platforms`, each with a URL and a signature. */
export function feedFor(
  version: string,
  platforms: readonly string[] = FEED_PLATFORMS,
) {
  return {
    version,
    platforms: Object.fromEntries(
      platforms.map((platform) => [
        platform,
        {
          url: `https://example.test/${platform}`,
          signature: `sig-${platform}`,
        },
      ]),
    ),
  };
}

/** Runs a script with the fakes first on PATH. */
export function runScript(
  script: string,
  args: string[],
  repo: FakeRepo,
  env: Record<string, string>,
  cwd: string,
) {
  const result = Bun.spawnSync(["bash", script, ...args], {
    cwd,
    env: { ...process.env, ...repo.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    code: result.exitCode,
    out: result.stdout.toString() + result.stderr.toString(),
  };
}
