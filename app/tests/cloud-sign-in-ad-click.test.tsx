import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import {
  CLOUD_SIGN_IN_ACTION,
  CloudSignIn,
} from "@/components/auth/cloud-sign-in";
import {
  HOSTED_SIGN_IN_PATH,
  hostedSignInAddress,
  SIGN_UP_ATTRIBUTION_FIELDS,
  withoutSignUpAttribution,
} from "@/lib/auth/hosted";
import { resumeUrlFor } from "@/lib/auth/resume";

/**
 * A visitor from an ad, on OpenBot Cloud's sign-in screen. open.bot's link brings them to this app
 * with the ad click on the address as `ft_<field>` parameters (only after they allowed tracking on
 * open.bot); the signed-in gate carries that address to the sign-in screen as `?next=`, and the
 * screen's `resumeUrlFor` makes it where sign-in brings them back.
 *
 * What must not regress:
 * - "Sign in or start a free trial" hands all 15 `ft_` fields to the hosted sign-in as their own
 *   parameters, under the same names, which the server keeps for a new account;
 * - the address they land back on carries none of it, and keeps the rest of the page they were on;
 * - a bare `utm_` or click id is not the click: never handed on, left where it is;
 * - `ft_hutk` is taken off and never handed on;
 * - with no click, the link is exactly what it was.
 */

const ORIGIN = "https://cloud.example.test";
const DOWNLOAD = "6f1c1b2a-3d4e-4f50-8a6b-7c8d9e0f1a2b";
/**
 * open.bot's own link to OpenBot Cloud, copied unchanged from the website's fixture (its test holds
 * the website's link builder to it), and the request this screen must open for it, which the
 * server's hosted sign-in test reads as its input. Test values only.
 */
const OPEN_BOT_LINK: string = JSON.parse(
  readFileSync(
    join(import.meta.dir, "fixtures/open-bot-cloud-link.json"),
    "utf8",
  ),
).link;
const SIGN_IN_REQUEST: {
  path: string;
  address: string;
  query: Record<string, string>;
} = JSON.parse(
  readFileSync(
    join(import.meta.dir, "fixtures/hosted-sign-in-request.json"),
    "utf8",
  ),
);
const CLICK = {
  ft_utm_source: "google",
  ft_utm_medium: "cpc",
  ft_utm_campaign: "Spring Sale 2027!",
  ft_utm_term: "ai+agents",
  ft_utm_content: "Hero_A",
  ft_gclid: "Test_Click-1",
  ft_gbraid: "Test_Gb-1",
  ft_wbraid: "Test_Wb-1",
  ft_fbclid: "Test_Fb-1",
  ft_li_fat_id: "Test_Li-1",
  ft_rdt_cid: "Test_Rd-1",
  ft_landing_path: "/download",
  ft_referrer_host: "search.example",
  ft_first_seen_at: "2026-12-01T10:00:00.000Z",
  ft_download_id: DOWNLOAD,
};
const HUTK = "0123456789abcdef0123456789abcdef";
const query = (extra: Record<string, string> = {}) =>
  new URLSearchParams({ ...CLICK, ...extra }).toString();

beforeAll(() => {
  if (!GlobalRegistrator.isRegistered)
    GlobalRegistrator.register({ url: `${ORIGIN}/sign` });
});
afterEach(cleanup);
afterAll(async () => {
  if (GlobalRegistrator.isRegistered) await GlobalRegistrator.unregister();
});

function signInLink(resumeUrl: string) {
  const { getByRole } = render(
    <QueryClientProvider client={new QueryClient()}>
      <CloudSignIn resumeUrl={resumeUrl} />
    </QueryClientProvider>,
  );
  const link = getByRole("link", { name: CLOUD_SIGN_IN_ACTION });
  return new URL(link.getAttribute("href") ?? "", ORIGIN);
}

/** The sign-in link's parameters other than `returnTo`. */
const handedOn = (href: URL) =>
  Object.fromEntries(
    [...href.searchParams].filter(([name]) => name !== "returnTo"),
  );

test("open.bot's own link: all 15 ft_ fields reach the hosted sign-in under their names, and they land back without them", () => {
  // The fields are exactly the ones this app hands on, no more and no fewer.
  expect([...SIGN_UP_ATTRIBUTION_FIELDS].sort()).toEqual(
    Object.keys(CLICK).sort(),
  );
  const landed = new URL(OPEN_BOT_LINK);
  // Landed on home with the click: the gate sends them to /sign?next=/?ref=…&ft_…
  const resumeUrl = resumeUrlFor(
    landed.origin,
    undefined,
    `${landed.pathname}${landed.search}`,
  );
  const href = signInLink(resumeUrl);
  expect(href.pathname).toBe(HOSTED_SIGN_IN_PATH);
  expect(handedOn(href)).toEqual(CLICK);
  // Exactly the request the server's test feeds its hosted sign-in.
  expect(`${href.pathname}${href.search}`).toBe(SIGN_IN_REQUEST.address);
  expect(Object.fromEntries(href.searchParams)).toEqual(SIGN_IN_REQUEST.query);
  const returnTo = new URL(href.searchParams.get("returnTo") ?? "");
  expect(returnTo.searchParams.get("ref")).toBe("openbot.co");
  for (const name of returnTo.searchParams.keys())
    expect(name.startsWith("ft_")).toBe(false);
});

test("the rest of the page they were on is kept; only the click is taken off", () => {
  const resumeUrl = resumeUrlFor(
    ORIGIN,
    undefined,
    `/chat?ask=hello&${query()}#top`,
  );
  const href = signInLink(resumeUrl);
  const returnTo = new URL(href.searchParams.get("returnTo") ?? "");
  expect(returnTo.pathname).toBe("/chat");
  expect(returnTo.searchParams.get("ask")).toBe("hello");
  expect(returnTo.hash).toBe("#top");
  for (const name of Object.keys(CLICK))
    expect(returnTo.searchParams.has(name)).toBe(false);
  expect(href.searchParams.get("ft_gclid")).toBe(CLICK.ft_gclid);
});

test("home with only the click on it comes back as the origin, as any other way home does", () => {
  const href = signInLink(resumeUrlFor(ORIGIN, undefined, `/?${query()}`));
  expect(href.searchParams.get("returnTo")).toBe(ORIGIN);
  expect(handedOn(href)).toEqual(CLICK);
});

test("a bare utm_ or click id is not the click: never handed on, and left on the return address", () => {
  const resumeUrl = resumeUrlFor(
    ORIGIN,
    undefined,
    `/chat?utm_source=google&gclid=Test_Click-2&download_id=${DOWNLOAD}`,
  );
  const href = signInLink(resumeUrl);
  expect(handedOn(href)).toEqual({});
  expect(href.searchParams.get("returnTo")).toBe(resumeUrl);
  // Beside an ft_ click, only the ft_ fields go.
  cleanup();
  const both = signInLink(
    resumeUrlFor(ORIGIN, undefined, `/?gclid=Bare-1&${query()}`),
  );
  expect(handedOn(both)).toEqual(CLICK);
  expect(
    new URL(both.searchParams.get("returnTo") ?? "").searchParams.get("gclid"),
  ).toBe("Bare-1");
});

test("HubSpot's visitor cookie is taken off and never handed on", () => {
  const href = signInLink(
    resumeUrlFor(ORIGIN, undefined, `/?${query({ ft_hutk: HUTK })}`),
  );
  expect(href.searchParams.has("ft_hutk")).toBe(false);
  expect(href.searchParams.has("hutk")).toBe(false);
  expect(href.toString().includes(HUTK)).toBe(false);
  expect(href.searchParams.get("returnTo")).toBe(ORIGIN);
});

test("a value longer than the server keeps is left out of the link and off the return address", () => {
  const resumeUrl = resumeUrlFor(
    ORIGIN,
    undefined,
    `/?${query({ ft_utm_content: "x".repeat(513), ft_download_id: "d".repeat(65) })}`,
  );
  const href = signInLink(resumeUrl);
  expect(href.searchParams.has("ft_utm_content")).toBe(false);
  expect(href.searchParams.has("ft_download_id")).toBe(false);
  expect(href.searchParams.get("ft_gclid")).toBe(CLICK.ft_gclid);
  expect(href.searchParams.get("returnTo")).toBe(ORIGIN);
  // At the bound, it goes.
  cleanup();
  const atBound = signInLink(
    resumeUrlFor(ORIGIN, undefined, `/?ft_utm_content=${"x".repeat(512)}`),
  );
  expect(atBound.searchParams.get("ft_utm_content")).toBe("x".repeat(512));
});

test("only a visitor cookie, or only values too long: nothing is handed on, and none of it stays on the return address", () => {
  for (const extra of [
    `ft_hutk=${HUTK}`,
    `ft_utm_content=${"x".repeat(600)}`,
  ]) {
    const resumeUrl = resumeUrlFor(ORIGIN, undefined, `/chat?ask=hi&${extra}`);
    const href = signInLink(resumeUrl);
    const returnTo = new URL(href.searchParams.get("returnTo") ?? "");
    expect(returnTo.pathname).toBe("/chat");
    expect(returnTo.searchParams.get("ask")).toBe("hi");
    expect(returnTo.searchParams.has("ft_hutk")).toBe(false);
    expect(returnTo.searchParams.has("ft_utm_content")).toBe(false);
    expect(handedOn(href)).toEqual({});
    cleanup();
  }
});

test("no click: the link is exactly what it was", () => {
  for (const resumeUrl of [ORIGIN, `${ORIGIN}/chat?ask=hello`]) {
    expect(signInLink(resumeUrl).href).toBe(
      new URL(hostedSignInAddress(resumeUrl), ORIGIN).href,
    );
    cleanup();
    expect(withoutSignUpAttribution(resumeUrl)).toEqual({
      returnTo: resumeUrl,
    });
  }
  expect(withoutSignUpAttribution("not an address")).toEqual({
    returnTo: "not an address",
  });
});
