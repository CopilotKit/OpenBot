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
  withSignUpAttributionAsSent,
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
  expect(([...SIGN_UP_ATTRIBUTION_FIELDS] as string[]).sort()).toEqual(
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

test("a campaign tag longer than the server takes is cut, never left out; any other field too long is left out; all come off the return address", () => {
  const resumeUrl = resumeUrlFor(
    ORIGIN,
    undefined,
    `/?${query({ ft_utm_content: "x".repeat(600), ft_landing_path: `/${"p".repeat(512)}`, ft_download_id: "d".repeat(65) })}`,
  );
  const href = signInLink(resumeUrl);
  // 600 characters: under the server's 2,048 for a tag, so it goes whole.
  expect(href.searchParams.get("ft_utm_content")).toBe("x".repeat(600));
  expect(href.searchParams.has("ft_landing_path")).toBe(false);
  expect(href.searchParams.has("ft_download_id")).toBe(false);
  expect(href.searchParams.get("ft_gclid")).toBe(CLICK.ft_gclid);
  expect(href.searchParams.get("returnTo")).toBe(ORIGIN);
  /*
   * Over 2,048 (only on an address too long to come through the signed-in gate whole, so the
   * screen's own reading): cut to 2,048, an emoji across the cut left out whole, never split.
   */
  const { attribution } = withoutSignUpAttribution(
    `${ORIGIN}/?ft_utm_term=${"t".repeat(3000)}&ft_utm_campaign=${encodeURIComponent(`${"c".repeat(2047)}\u{1F680}`)}&ft_gclid=${"g".repeat(513)}`,
  );
  expect(attribution).toEqual({
    ft_utm_term: "t".repeat(2048),
    ft_utm_campaign: "c".repeat(2047),
  });
});

test("only a visitor cookie, or only values too long: nothing is handed on, and none of it stays on the return address", () => {
  for (const extra of [`ft_hutk=${HUTK}`, `ft_gclid=${"x".repeat(600)}`]) {
    const resumeUrl = resumeUrlFor(ORIGIN, undefined, `/chat?ask=hi&${extra}`);
    const href = signInLink(resumeUrl);
    const returnTo = new URL(href.searchParams.get("returnTo") ?? "");
    expect(returnTo.pathname).toBe("/chat");
    expect(returnTo.searchParams.get("ask")).toBe("hi");
    expect(returnTo.searchParams.has("ft_hutk")).toBe(false);
    expect(returnTo.searchParams.has("ft_gclid")).toBe(false);
    expect(handedOn(href)).toEqual({});
    cleanup();
  }
});

test("the gate takes the click as the visitor's address carried it, not as the router rewrote it", () => {
  // The router writes an 18-digit id back in quotes and a name given twice as a list.
  const rewritten =
    "/chat?ask=hi&ft_utm_campaign=%22120212345678901234%22&ft_gclid=%5B%22a%22%2C%22b%22%5D";
  const address = {
    pathname: "/chat",
    search: "?ask=hi&ft_utm_campaign=120212345678901234&ft_gclid=a&ft_gclid=b",
  };
  const asSent = withSignUpAttributionAsSent(rewritten, address);
  expect(asSent).toBe(
    "/chat?ask=hi&ft_utm_campaign=120212345678901234&ft_gclid=a&ft_gclid=b",
  );
  const { attribution } = withoutSignUpAttribution(`${ORIGIN}${asSent}`);
  expect(attribution).toEqual({
    ft_utm_campaign: "120212345678901234",
    ft_gclid: "a",
  });
  // The fragment the router kept stays; ft_hutk is taken from the address too, to be taken off.
  expect(
    withSignUpAttributionAsSent("/?ft_gclid=%22x%22#top", {
      pathname: "/",
      search: `?ft_gclid=1e3&ft_hutk=${HUTK}`,
    }),
  ).toBe(`/?ft_gclid=1e3&ft_hutk=${HUTK}#top`);
  // Another page (a navigation inside the app), or an address with no click: as the router wrote it.
  expect(
    withSignUpAttributionAsSent(rewritten, { ...address, pathname: "/" }),
  ).toBe(rewritten);
  expect(
    withSignUpAttributionAsSent("/chat?ask=%22hi%22", {
      pathname: "/chat",
      search: "?ask=hi",
    }),
  ).toBe("/chat?ask=%22hi%22");
});

test("an address that hasn't caught up with a navigation to the same path with another query lends the gate no click", () => {
  // The router is on /chat?ask=new; the browser's address still shows the page before, with its click.
  expect(
    withSignUpAttributionAsSent("/chat?ask=new", {
      pathname: "/chat",
      search: `?ask=old&ft_gclid=X&ft_hutk=${HUTK}`,
    }),
  ).toBe("/chat?ask=new");
  expect(
    withSignUpAttributionAsSent("/chat?ask=new&from=x", {
      pathname: "/chat",
      search: "?ask=old&ft_gclid=X",
    }),
  ).toBe("/chat?ask=new&from=x");
  // The same names with values the router rewrote: the same page.
  expect(
    withSignUpAttributionAsSent("/chat?ask=%221.0%22", {
      pathname: "/chat",
      search: "?ask=1.0&ft_gclid=X",
    }),
  ).toBe("/chat?ask=%221.0%22&ft_gclid=X");
});

test("with no browser address to read (a test's or a server's gate), the gate's address is as the router wrote it", () => {
  expect(withSignUpAttributionAsSent("/?ft_gclid=%22x%22", undefined)).toBe(
    "/?ft_gclid=%22x%22",
  );
});

test("the rest of the return address stays as it was written, never re-encoded", () => {
  const { returnTo } = withoutSignUpAttribution(
    `${ORIGIN}/chat?ask=hello%20world&x=a%2Bb&flag&ft_gclid=G#h`,
  );
  expect(returnTo).toBe(`${ORIGIN}/chat?ask=hello%20world&x=a%2Bb&flag#h`);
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
