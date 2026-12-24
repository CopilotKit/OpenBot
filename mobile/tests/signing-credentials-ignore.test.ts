import { expect, setDefaultTimeout, test } from "bun:test";
import { resolve } from "node:path";

setDefaultTimeout(15_000);

test("Git ignores local mobile signing credentials", () => {
  const credentials = [
    "mobile/credentials.json",
    "mobile/AuthKey_EXAMPLE.p8",
    "mobile/signing/distribution.p12",
    "mobile/signing/profile.mobileprovision",
    "mobile/upload.jks",
    "mobile/upload.keystore",
    "mobile/signing/private.key",
    "mobile/signing/private.pem",
  ];
  const result = Bun.spawnSync(
    [
      "git",
      "-c",
      "core.excludesFile=/dev/null",
      "check-ignore",
      "--no-index",
      "--",
      ...credentials,
      "mobile/eas.json",
      "mobile/.env.example",
    ],
    { cwd: resolve(import.meta.dir, "../..") },
  );

  expect(result.stdout.toString().trim().split("\n")).toEqual(credentials);
  expect(result.exitCode).toBe(0);
});
