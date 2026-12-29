import { describe, expect, test } from "bun:test";
import { commandKeyId, signCommand, toBase64 } from "./management-contract";
import {
  checkSupportEntry,
  SUPPORT_ENTRY_SECONDS,
  signSupportEntry,
} from "./support-entry";

/** A real Ed25519 key pair, as the management service's command key is. */
async function commandKey() {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const publicKey = toBase64(
    new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)),
  );
  return {
    privateKey: pair.privateKey,
    publicKey,
    keyId: await commandKeyId(publicKey),
    sign: async (message: Uint8Array) =>
      new Uint8Array(
        await crypto.subtle.sign(
          { name: "Ed25519" },
          pair.privateKey,
          message as BufferSource,
        ),
      ),
  };
}

const request = {
  aud: "https://api.open.bot/some/path",
  sub: "sam@copilotkit.ai",
  name: "Sam Lee",
  org: "019ed791-bccb-7383-8fc4-51922f36737e",
};

describe("a support entry ticket", () => {
  test("signed by a trusted key, for this OpenBot, is admitted with who and where", async () => {
    const key = await commandKey();
    const { ticket } = await signSupportEntry(request, key);
    const checked = await checkSupportEntry(ticket, {
      publicKeys: [key.publicKey],
      audience: "https://api.open.bot",
    });
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    expect(checked.claims.org).toBe(request.org);
    expect(checked.claims.sub).toBe(request.sub);
    expect(checked.claims.aud).toBe("https://api.open.bot");
    expect(checked.keyId).toBe(key.keyId);
  });

  test("is refused by every other OpenBot, by a key nobody trusts, and once tampered with", async () => {
    const key = await commandKey();
    const other = await commandKey();
    const { ticket } = await signSupportEntry(request, key);
    expect(
      await checkSupportEntry(ticket, {
        publicKeys: [key.publicKey],
        audience: "https://openbot.acme.com",
      }),
    ).toEqual({ ok: false, reason: "wrong-audience" });
    expect(
      await checkSupportEntry(ticket, {
        publicKeys: [other.publicKey],
        audience: "https://api.open.bot",
      }),
    ).toEqual({ ok: false, reason: "untrusted-key" });
    const [header, payload, signature] = ticket.split(".");
    const swapped = JSON.parse(
      atob((payload as string).replace(/-/g, "+").replace(/_/g, "/")),
    );
    swapped.org = "another-organization";
    const forged = `${header}.${btoa(JSON.stringify(swapped)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}.${signature}`;
    expect(
      await checkSupportEntry(forged, {
        publicKeys: [key.publicKey],
        audience: "https://api.open.bot",
      }),
    ).toEqual({ ok: false, reason: "bad-signature" });
  });

  test("stops working once its two minutes are up", async () => {
    const key = await commandKey();
    const signedAt = new Date("2026-12-16T09:00:00Z");
    const { ticket } = await signSupportEntry(request, {
      ...key,
      now: signedAt,
    });
    const later = new Date(
      signedAt.getTime() + (SUPPORT_ENTRY_SECONDS + 61) * 1000,
    );
    expect(
      await checkSupportEntry(ticket, {
        publicKeys: [key.publicKey],
        audience: "https://api.open.bot",
        now: later,
      }),
    ).toEqual({ ok: false, reason: "expired" });
  });

  test("a command's signature by the same key never passes as a ticket", async () => {
    const key = await commandKey();
    const command = await signCommand(
      {
        id: "11111111-1111-4111-8111-111111111111",
        installId: "22222222-2222-4222-8222-222222222222",
        kind: "restart",
        args: {},
        issuedAt: "2026-12-16T09:00:00Z",
        expiresAt: "2026-12-16T10:00:00Z",
        keyId: key.keyId,
      } as Parameters<typeof signCommand>[0],
      key.privateKey,
    );
    const { ticket } = await signSupportEntry(request, key);
    const [header, payload] = ticket.split(".");
    const commandSignature = command.signature
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    expect(
      await checkSupportEntry(`${header}.${payload}.${commandSignature}`, {
        publicKeys: [key.publicKey],
        audience: "https://api.open.bot",
      }),
    ).toEqual({ ok: false, reason: "bad-signature" });
  });
});
