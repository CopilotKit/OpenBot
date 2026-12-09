import { describe, expect, test } from "bun:test";
import { withPolicies } from "@/lib/mcp-apps/agent";
import { widgetPolicy, withWidgetPolicy } from "@/lib/mcp-apps/policy";

/**
 * The policy an MCP Apps widget is drawn under (MCP Apps 2026-01-26, "Content Security Policy"):
 * exactly what its resource declared, the spec's default when it declared nothing, and never a
 * domain that could break out of the policy or the tag it is written in. Pinned on real pages: a
 * built single-file widget, one with no head, and a page sent as base64.
 */

const SPEC_DEFAULT =
  "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; media-src 'self' data:; connect-src 'none'; frame-src 'none'; base-uri 'self'";

describe("a widget's policy", () => {
  test("declared nothing, it gets the spec's default: no network, no frames", () => {
    expect(widgetPolicy()).toBe(SPEC_DEFAULT);
    expect(widgetPolicy({})).toBe(SPEC_DEFAULT);
    expect(widgetPolicy({ connectDomains: [] })).toBe(SPEC_DEFAULT);
  });

  test("it reaches exactly the domains it declared, each where the spec maps it", () => {
    const policy = widgetPolicy({
      connectDomains: ["https://api.weather.com", "wss://realtime.service.com"],
      resourceDomains: ["https://cdn.jsdelivr.net", "https://*.cloudflare.com"],
      frameDomains: ["https://www.youtube.com"],
    });
    expect(policy).toContain(
      "connect-src https://api.weather.com wss://realtime.service.com",
    );
    expect(policy).toContain(
      "script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://*.cloudflare.com",
    );
    expect(policy).toContain(
      "img-src 'self' data: https://cdn.jsdelivr.net https://*.cloudflare.com",
    );
    expect(policy).toContain("frame-src https://www.youtube.com");
    expect(policy).toContain("base-uri 'self'");
  });

  test("a domain that could end the policy or the tag is dropped", () => {
    const policy = widgetPolicy({
      connectDomains: [
        "https://ok.example.com",
        "https://x.com; script-src *",
        'https://x.com" onload="alert(1)',
        "*",
        "https://x.com/<script>",
        42,
      ],
    });
    expect(policy).toContain("connect-src https://ok.example.com;");
    expect(policy).not.toContain("script-src *");
    expect(policy).not.toContain('"');
    expect(policy).not.toContain("<");
  });
});

describe("a widget's page", () => {
  const META = `<meta http-equiv="Content-Security-Policy" content="${SPEC_DEFAULT}">`;

  test("gets its policy as the first thing in its head, before its own scripts", () => {
    const page =
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><script src="x.js"></script></head><body></body></html>';
    expect(withWidgetPolicy(page)).toBe(
      `<!doctype html><html lang="en"><head>${META}<meta charset="utf-8"><script src="x.js"></script></head><body></body></html>`,
    );
    // A <header> is not the head.
    expect(withWidgetPolicy("<header>hi</header>")).toBe(
      `${META}<header>hi</header>`,
    );
  });

  test("with no head, right after its doctype", () => {
    expect(withWidgetPolicy("<!DOCTYPE html><p>hi</p>")).toBe(
      `<!DOCTYPE html><head>${META}</head><p>hi</p>`,
    );
  });

  test("sits on OpenBot's card, and a color that could end the rule is left out", () => {
    expect(
      withWidgetPolicy("<head></head>", null, "oklch(0.206 0.019 252.1)"),
    ).toBe(
      `<head>${META}<style>html{background-color:oklch(0.206 0.019 252.1)}</style></head>`,
    );
    expect(
      withWidgetPolicy("<head></head>", null, "red}</style><script>alert(1)"),
    ).toBe(`<head>${META}</head>`);
  });

  test("every HTML page of a read gets its policy, a base64 one decoded first", () => {
    const decode = (base64: string) => Buffer.from(base64, "base64").toString();
    const read = withPolicies(
      {
        contents: [
          {
            uri: "ui://weather/forecast.html",
            mimeType: "text/html;profile=mcp-app",
            text: "<head></head><p>Forecast</p>",
            _meta: {
              ui: { csp: { connectDomains: ["https://api.weather.com"] } },
            },
          },
          {
            uri: "ui://weather/blob.html",
            mimeType: "text/html;profile=mcp-app",
            blob: Buffer.from("<head></head><p>Été</p>").toString("base64"),
            _meta: { ui: { prefersBorder: false } },
          },
          {
            uri: "ui://weather/data.json",
            mimeType: "application/json",
            text: "{}",
          },
        ],
      },
      decode,
      { card: "white", panel: "whitesmoke" },
    ) as { contents: Record<string, unknown>[] };
    const [page, blob, data] = read.contents;
    expect(page?.text).toContain("connect-src https://api.weather.com");
    expect(page?.text).toContain("background-color:white");
    expect(blob?.blob).toBeUndefined();
    expect(blob?.text).toContain("<p>Été</p>");
    expect(blob?.text).toContain("background-color:whitesmoke");
    expect(data?.text).toBe("{}");
  });
});
