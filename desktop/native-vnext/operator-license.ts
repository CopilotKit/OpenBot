import { readSync } from "node:fs";
import { isFeatureEnabled, verifyLicense } from "@copilotkit/license-verifier";

const limit = 16_384;

function readLicense(): string | null {
  const bytes = Buffer.alloc(limit + 1);
  let length = 0;
  try {
    while (length < bytes.length) {
      const read = readSync(0, bytes, length, bytes.length - length, null);
      if (read === 0) {
        return bytes.subarray(0, length).toString("utf8").trim();
      }
      length += read;
    }
    return null;
  } finally {
    bytes.fill(0);
  }
}

function check() {
  const token = readLicense();
  if (!token) return { status: "invalid" };
  const result = verifyLicense(token);
  const license = result.license;
  // The canonical verifier only reports "expired" after completing signature verification.
  // A caller may keep the signed organization binding while replacing an expired license.
  // This helper runs only in the native Self-Contained runtime, which accepts a plain
  // self-hosted license and the 30-day local evaluation license that CopilotKit sign-in
  // issues. The owned Intelligence API binds the latter to this installation.
  const evaluation = license?.purpose === "local_evaluation";
  if (
    !license ||
    (license.purpose !== undefined && !evaluation) ||
    (!result.valid && result.error !== "expired")
  ) {
    return { status: "invalid" };
  }
  return {
    status: result.valid ? "valid" : "expired",
    orgId: license.owner.org_id,
    expiresAt: license.expires_at,
    evaluation,
    // Whether the licence grants Learning: what SCv1's server gates Learning on (the runtime
    // entitlement's `learning`), so Desktop turns the native Learning pipeline on the same way.
    learning: isFeatureEnabled(license, "learning"),
  };
}

try {
  process.stdout.write(JSON.stringify(check()));
} catch {
  process.stdout.write('{"status":"invalid"}');
}
