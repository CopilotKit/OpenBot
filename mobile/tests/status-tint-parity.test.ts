/**
 * The phone's danger and warning tints (../src/components/status-tint.ts) are the web app's
 * (app/src/components/ui/status-tint.ts) at the same strengths, light and dark. The phone names the web's
 * `destructive` tone `danger`, as HeroUI Native does, and sets a badge's words' color on its Text rather than on
 * the tinted View, so only the tint itself is compared.
 */
import { expect, test } from "bun:test";
import {
  statusFill as webStatusFill,
  statusInk as webStatusInk,
} from "../../app/src/components/ui/status-tint";
import { statusFill, statusInk } from "../src/components/status-tint";

/** The web's tone for each of the phone's. */
const TONES = { danger: "destructive", warning: "warning" } as const;

/** The background classes of a class list, with the phone's tone named as the web names it. */
function tints(classes: string, phoneTone: string, webTone: string): string[] {
  return classes
    .replaceAll(phoneTone, webTone)
    .split(/\s+/)
    .filter((name) => /^(dark:)?bg-/.test(name))
    .sort();
}

test("a notice's fill is the web app's, 10% in light and 20% in dark", () => {
  for (const [phone, web] of Object.entries(TONES)) {
    expect({
      tone: phone,
      fill: tints(statusFill[phone as keyof typeof TONES], phone, web),
    }).toEqual({
      tone: phone,
      fill: tints(webStatusFill[web], web, web),
    });
  }
});

test("a badge's tint is the web app's, 10% in light and dark", () => {
  for (const [phone, web] of Object.entries(TONES)) {
    expect({
      tone: phone,
      ink: tints(statusInk[phone as keyof typeof TONES], phone, web),
    }).toEqual({
      tone: phone,
      ink: tints(webStatusInk[web], web, web),
    });
  }
});
