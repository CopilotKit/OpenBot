/**
 * Which pictures a Bot wrote wait for a tap, on the phone and in the web app, held to each other: an address from
 * another host waits, one from this OpenBot loads (app/src/lib/web-resources.ts `isWebAddress`, `hostOf`). Both read
 * the same rule from shared/web-address.ts; this holds what each side builds on it.
 *
 * Outside a browser the web app is its stand-in origin, so the phone is given that origin as its server.
 *
 * Where the phone differs from the web app today, the case is `test.failing`: the web app is the reference.
 */
import { describe, expect, test } from "bun:test";
import { hostOf, isWebAddress } from "../../app/src/lib/web-resources";
import {
  heldImageHost,
  heldImageLabel,
  isHeldAddress,
  showImageWords,
} from "../src/held-images";

/** The web app's own origin outside a browser (web-resources.ts). */
const ORIGIN = "http://openbot.invalid";

const ADDRESSES = [
  "https://someone.example/x.png?d=what-it-knows",
  "http://someone.example/x.png",
  "  https://someone.example/padded.png  ",
  "HTTPS://SOMEONE.EXAMPLE/LOUD.PNG",
  "https://openbot.invalid/api/files/1",
  "http://openbot.invalid/api/files/1",
  "http://openbot.invalid:8080/api/files/1",
  "/api/files/1",
  "files/1.png",
  "data:image/png;base64,AAAA",
  "blob:http://openbot.invalid/1234",
  "javascript:alert(1)",
  "mailto:someone@example.com",
  "not an address",
  "",
];

describe("pictures from another host", () => {
  test("wait for a tap on both, and load at once from this OpenBot", () => {
    for (const address of ADDRESSES)
      expect({ address, held: isHeldAddress(address, [ORIGIN]) }).toEqual({
        address,
        held: isWebAddress(address),
      });
  });

  test("name the same host on their button", () => {
    for (const address of ADDRESSES.filter((one) => /^\s*https?:/i.test(one)))
      expect(heldImageHost(address, [ORIGIN])).toBe(hostOf(address));
  });

  test("say what they show, and what the button does, in the web app's words", async () => {
    // The web app's tile writes its words inside the component (app/src/components/web-image.tsx).
    const tile = await Bun.file(
      new URL("../../app/src/components/web-image.tsx", import.meta.url),
    ).text();
    const standIn = /alt\.trim\(\) \|\| "([^"]+)"/.exec(tile)?.[1];
    expect(standIn).toBeDefined();
    expect(heldImageLabel("")).toBe(standIn as string);
    expect(heldImageLabel("   ")).toBe(standIn as string);
    expect(heldImageLabel("  A chart of sales ")).toBe("A chart of sales");
    expect(tile).toContain('action="Show image"');
    expect(tile).toContain("From {host}");
    expect(showImageWords(undefined)).toBe("Show image");
    expect(showImageWords(hostOf(ADDRESSES[0] as string))).toBe(
      "Show image from someone.example",
    );
  });

  // Known difference: the web is the reference; see the phonecopies report
  test.failing("a protocol-relative address waits for a tap, as on the web", () => {
    expect(isHeldAddress("//someone.example/x.png", [ORIGIN])).toBe(
      isWebAddress("//someone.example/x.png"),
    );
  });
});
