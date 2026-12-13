/**
 * Every message the management service signs for an install, held to the same rules: it names the
 * install it is for, under the signature, and the agent refuses it for any other install; it has an
 * issue time and an expiry the agent checks; and once accepted it cannot be run or acted on again
 * for as long as it is in force, however many messages come after it (JWT's `aud`, `exp` and `jti`,
 * RFC 7519 section 4.1; TUF's rollback and freeze checks).
 *
 * The list of signed messages is read from the contract itself: any schema there with a
 * `signature` is one. A new one fails here until it is added below with its checks.
 */
import { describe, expect, test } from "bun:test";
import * as contract from "../../shared/management-contract";
import {
  DESIRED_STATE_KIND,
  NO_INSTALL_REASON,
  OTHER_INSTALL_REASON,
  readCommands,
  readDesiredState,
  signDesiredState,
  type UnsignedDesiredState,
} from "../../shared/management-contract";
import { commandHarness, INSTALL, OTHER_INSTALL } from "./command-harness";

const signedSchemas = Object.entries(contract as Record<string, unknown>)
  // Read by shape rather than instanceof, so a second copy of zod can never hide one.
  .filter(([, value]) => {
    const shape = (value as { shape?: unknown } | null)?.shape;
    return typeof shape === "object" && shape !== null && "signature" in shape;
  })
  .map(([name]) => name)
  .sort();

/** The checks each signed message passes. Adding a signed message to the contract means adding it here. */
const checked: Record<string, () => Promise<void>> = {
  Command: async () => {
    const { sign, agent, patches, clock, publicKey } = await commandHarness();
    const read = (value: unknown, requireInstall = true) =>
      readCommands([value], {
        publicKey,
        installId: INSTALL,
        requireInstall,
        now: clock.now,
      });
    // Audience.
    expect(
      (await read(await sign({ id: "a", installId: OTHER_INSTALL }))).ignored,
    ).toEqual([{ id: "a", reason: OTHER_INSTALL_REASON }]);
    expect(
      (await read(await sign({ id: "b", installId: undefined }))).ignored,
    ).toEqual([{ id: "b", reason: NO_INSTALL_REASON }]);
    // Freshness.
    const expired = await sign({
      id: "c",
      expiresAt: new Date(clock.now.getTime() - 1).toISOString(),
    });
    expect((await read(expired)).ignored).toEqual([
      { id: "c", reason: "expired" },
    ]);
    // Replay for its whole lifetime, past any number of newer commands.
    const first = await sign({
      id: "d",
      expiresAt: new Date(clock.now.getTime() + 2 * 86_400_000).toISOString(),
    });
    await agent.handleCommands([first]);
    for (let index = 0; index < 300; index += 1) {
      clock.now = new Date(clock.now.getTime() + 60_000);
      await agent.handleCommands([await sign({ id: `n-${index}` })]);
    }
    const ran = patches.length;
    await agent.handleCommands([first]);
    expect(patches).toHaveLength(ran);
  },
  SignedDesiredState: async () => {
    const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
      "sign",
      "verify",
    ])) as CryptoKeyPair;
    const publicKey = contract.toBase64(
      new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)),
    );
    const now = new Date("2026-11-19T12:00:00Z");
    const sign = (overrides: Partial<UnsignedDesiredState>) =>
      signDesiredState(
        {
          kind: DESIRED_STATE_KIND,
          installId: INSTALL,
          counter: 1,
          issuedAt: new Date(now.getTime() - 1000).toISOString(),
          expiresAt: new Date(now.getTime() + 60_000).toISOString(),
          desired: null,
          window: { weekday: 0, startUtc: "00:00", hours: 168 },
          paused: false,
          ...overrides,
        },
        pair.privateKey,
      );
    const read = (
      value: unknown,
      last: contract.AcceptedDesiredState | null = null,
    ) =>
      readDesiredState([value], { publicKey, installId: INSTALL, last, now });
    // Audience.
    expect((await read(await sign({ installId: OTHER_INSTALL }))).ok).toBe(
      false,
    );
    // Freshness.
    expect(
      (
        await read(
          await sign({ expiresAt: new Date(now.getTime() - 1).toISOString() }),
        )
      ).ok,
    ).toBe(false);
    // Replay for its whole lifetime: an older one after a newer was accepted.
    const older = await sign({ counter: 5 });
    const newer = await sign({ counter: 500 });
    expect(
      (
        await read(older, {
          installId: INSTALL,
          counter: newer.counter,
          signature: newer.signature,
        })
      ).ok,
    ).toBe(false);
  },
};

describe("every signed management message", () => {
  test("is in the list of messages checked here", () => {
    expect(signedSchemas).toEqual(Object.keys(checked).sort());
  });

  test("names its install under the signature, with an issue time and an expiry", () => {
    for (const name of signedSchemas) {
      const { shape } = (
        contract as unknown as Record<string, { shape: object }>
      )[name]!;
      for (const field of ["installId", "issuedAt", "expiresAt"])
        expect({ name, field, present: field in shape }).toEqual({
          name,
          field,
          present: true,
        });
    }
  });

  for (const [name, check] of Object.entries(checked))
    test(
      `${name}: refused for another install, once expired, and when replayed in force`,
      check,
    );
});
