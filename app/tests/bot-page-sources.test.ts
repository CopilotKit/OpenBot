import { expect, test } from "bun:test";
import {
  isFromSources,
  PAGE_FONT_FILES,
  PAGE_FONT_STYLESHEETS,
  PAGE_LIBRARY_SOURCES,
  sourceName,
} from "@openbot/shared/bot-page-sources";
import { HTML_DESIGN_GUIDE } from "@openbot/shared/html-design-guide";
import { framePolicy } from "@/lib/copilot/sandboxed-frame";

/**
 * A page a Bot builds loads scripts and stylesheets from the CDNs Claude's artifacts load from, and
 * makes no network call (shared/bot-page-sources.ts). The frame's policy and the design guide a Bot
 * reads both come from that one list. Before, the guide told a Bot any CDN loads while the frame let
 * any script and any call through; now neither can say something the other doesn't.
 */

/** The policy's directives, by name. */
function directives(policy: string): Map<string, string[]> {
  return new Map(
    policy.split(";").map((part) => {
      const [name, ...values] = part.trim().split(/\s+/);
      return [name ?? "", values];
    }),
  );
}

const OWN = "https://bot.example.com";

test("the frame's policy loads scripts and styles from Claude's CDNs only, and makes no call", () => {
  const policy = directives(framePolicy([OWN]));
  expect(policy.get("default-src")).toEqual(["'none'"]);
  expect(policy.get("connect-src")).toEqual(["'none'"]);
  expect(policy.get("script-src")).toEqual([
    "'unsafe-inline'",
    "'unsafe-eval'",
    ...PAGE_LIBRARY_SOURCES,
  ]);
  expect(policy.get("style-src")).toEqual([
    "'unsafe-inline'",
    ...PAGE_LIBRARY_SOURCES,
    ...PAGE_FONT_STYLESHEETS,
  ]);
  expect(policy.get("font-src")).toEqual([
    "data:",
    ...PAGE_LIBRARY_SOURCES,
    ...PAGE_FONT_FILES,
  ]);
  expect(policy.get("img-src")).toEqual([OWN, "data:", "blob:"]);
  expect(policy.get("media-src")).toEqual([OWN, "data:", "blob:"]);
});

test("the design guide names every host the frame loads from, and says calls fail", () => {
  for (const source of [
    ...PAGE_LIBRARY_SOURCES,
    ...PAGE_FONT_STYLESHEETS,
    ...PAGE_FONT_FILES,
  ])
    expect(HTML_DESIGN_GUIDE).toContain(sourceName(source));
  expect(HTML_DESIGN_GUIDE).toContain("No network calls.");
  expect(HTML_DESIGN_GUIDE).not.toContain(
    "CDN <script> and <link> tags do load",
  );
});

test("a source reads as a policy reads it: a whole host, or the paths under a path", () => {
  const cdns = PAGE_LIBRARY_SOURCES;
  expect(
    isFromSources(
      "https://cdn.jsdelivr.net/npm/chart.js@4/dist/chart.umd.min.js",
      cdns,
    ),
  ).toBe(true);
  expect(
    isFromSources("https://cdn.jsdelivr.net/gh/someone/repo/x.js", cdns),
  ).toBe(false);
  expect(
    isFromSources("https://cdn.jsdelivr.net/npm/../gh/someone/repo/x.js", cdns),
  ).toBe(false);
  expect(
    isFromSources(
      "https://cdnjs.cloudflare.com/ajax/libs/d3/7.9.0/d3.min.js",
      cdns,
    ),
  ).toBe(true);
  expect(isFromSources("https://unpkg.com.example.com/x.js", cdns)).toBe(false);
  expect(isFromSources("http://unpkg.com/x.js", cdns)).toBe(false);
  expect(isFromSources("https://esm.sh/react", cdns)).toBe(false);
  expect(isFromSources("not a url", cdns)).toBe(false);
});
