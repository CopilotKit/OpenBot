/** Keep preview app, plist, pinned runtime and immutable tag identities in agreement. */
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  object,
  previewCandidate,
  previewChannel,
} from "../../scripts/preview-release";

export function preparePreviewBuild(
  desktop: string,
  requestedChannel: string,
  repository: string,
) {
  const channel = previewChannel(requestedChannel);
  const recordPath = join(desktop, "build-version.json");
  const record = object(
    JSON.parse(readFileSync(recordPath, "utf8")),
    "desktop build identity",
  );
  const original = String(record.version);
  if (record.previewChannel !== undefined && record.previewChannel !== channel)
    throw new Error(
      "A prepared preview cannot be relabeled; generate a fresh internal build identity first",
    );
  const raw = /^(\d+\.\d+\.\d+-internal\.[1-9]\d*)\.g([0-9a-f]{12})$/.exec(
    original,
  );
  const version = raw
    ? `${raw[1]}.${channel === "nightly" ? 0 : 1}.g${raw[2]}`
    : original;
  const prepared = { ...record, version, previewChannel: channel };
  const candidate = previewCandidate(prepared, channel, repository);
  const configPath = join(desktop, "src-tauri/tauri.build-version.conf.json");
  const config = object(
    JSON.parse(readFileSync(configPath, "utf8")),
    "Tauri build identity",
  );
  const plistPath = join(desktop, "src-tauri/build-version.plist");
  const plist = readFileSync(plistPath, "utf8");
  const field = /<key>OpenBotBuildVersion<\/key>\s*<string>([^<]*)<\/string>/;
  const existing = field.exec(plist);
  if (config.version !== original || !existing || existing[1] !== original)
    throw new Error(
      "Desktop metadata, Tauri config and plist versions must agree before preview preparation",
    );
  const nextPlist = plist.replace(
    field,
    `<key>OpenBotBuildVersion</key><string>${version}</string>`,
  );
  writeFileSync(recordPath, `${JSON.stringify(prepared, null, 2)}\n`);
  writeFileSync(
    configPath,
    `${JSON.stringify({ ...config, version }, null, 2)}\n`,
  );
  writeFileSync(plistPath, nextPlist);
  return candidate;
}
if (import.meta.main) {
  try {
    if (process.argv.length !== 3)
      throw new Error(
        "Usage: bun desktop/scripts/preview-version.ts nightly|dev",
      );
    console.log(
      JSON.stringify(
        preparePreviewBuild(
          resolve(import.meta.dir, ".."),
          process.argv[2] ?? "",
          process.env.GITHUB_REPOSITORY || "CopilotKit/OpenBot",
        ),
        null,
        2,
      ),
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
