import { readSync } from "node:fs";
import { verifyLicense } from "@copilotkit/license-verifier";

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
    if (
        !license ||
        license.purpose !== undefined ||
        (!result.valid && result.error !== "expired")
    ) {
        return { status: "invalid" };
    }
    return {
        status: result.valid ? "valid" : "expired",
        orgId: license.owner.org_id,
        expiresAt: license.expires_at,
    };
}

try {
    process.stdout.write(JSON.stringify(check()));
} catch {
    process.stdout.write('{"status":"invalid"}');
}
