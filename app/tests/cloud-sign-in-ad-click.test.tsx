import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { StrictMode } from "react";
import {
  CLOUD_SIGN_IN_ACTION,
  CloudSignIn,
} from "@/components/auth/cloud-sign-in";
import {
  forgetSignUpClick,
  HOSTED_SIGN_IN_PATH,
  hostedSignInAddress,
  keepSignUpClick,
  keptClickDeps,
  keptSignUpClick,
  keptSignUpClickUntil,
  SIGN_UP_ATTRIBUTION_BUDGET,
  SIGN_UP_ATTRIBUTION_FIELDS,
  REQUEST_LINE_MAX,
  sentLength,
  signsInThroughCloud,
  signUpClickApart,
  withoutSignUpAttribution,
  withSignUpAttributionAsSent,
} from "@/lib/auth/hosted";
import { resumeUrlFor, signInReturnPath } from "@/lib/auth/resume";
import {
  fittedReturnPath,
  PARKED_PARAM,
  restoreParkedReturn,
} from "@/lib/auth/return-address";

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
afterEach(() => {
  cleanup();
  forgetSignUpClick();
});
afterAll(async () => {
  if (GlobalRegistrator.isRegistered) await GlobalRegistrator.unregister();
});

function signInLink(resumeUrl: string, strict = false) {
  const screen = (
    <QueryClientProvider client={new QueryClient()}>
      <CloudSignIn resumeUrl={resumeUrl} />
    </QueryClientProvider>
  );
  const { getByRole } = render(
    strict ? <StrictMode>{screen}</StrictMode> : screen,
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

test("a campaign tag is cut to 150 characters, never left out; a click id the server wouldn't take, or any other field too long, is left out; all come off the return address", () => {
  const resumeUrl = resumeUrlFor(
    ORIGIN,
    undefined,
    `/?${query({ ft_utm_content: "x".repeat(600), ft_landing_path: `/${"p".repeat(512)}`, ft_download_id: "d".repeat(65) })}`,
  );
  const href = signInLink(resumeUrl);
  // All the server keeps of a tag is 150 characters.
  expect(href.searchParams.get("ft_utm_content")).toBe("x".repeat(150));
  expect(href.searchParams.has("ft_landing_path")).toBe(false);
  expect(href.searchParams.has("ft_download_id")).toBe(false);
  expect(href.searchParams.get("ft_gclid")).toBe(CLICK.ft_gclid);
  expect(href.searchParams.get("returnTo")).toBe(ORIGIN);
  // Cut by characters: an emoji across the cut is left out whole, never split.
  const { attribution } = withoutSignUpAttribution(
    `${ORIGIN}/?ft_utm_term=${"t".repeat(3000)}&ft_utm_campaign=${encodeURIComponent(`${"c".repeat(149)}\u{1F680}x`)}&ft_utm_source=${encodeURIComponent("\u{1F680}".repeat(151))}&ft_gclid=${"g".repeat(257)}&ft_fbclid=${encodeURIComponent("a b")}&ft_wbraid=W.b_~-1`,
  );
  expect(attribution).toEqual({
    ft_utm_term: "t".repeat(150),
    ft_utm_campaign: `${"c".repeat(149)}\u{1F680}`,
    ft_utm_source: "\u{1F680}".repeat(150),
    // The server's rule for a click id: [A-Za-z0-9._~-], 1 to 256.
    ft_wbraid: "W.b_~-1",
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
    withSignUpAttributionAsSent(`/?ft_gclid=%221e3%22&ft_hutk=${HUTK}#top`, {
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
    withSignUpAttributionAsSent("/chat?ask=%221.0%22&ft_gclid=X", {
      pathname: "/chat",
      search: "?ask=1.0&ft_gclid=X",
    }),
  ).toBe("/chat?ask=%221.0%22&ft_gclid=X");
  // The same page with another click (the router's is newer): another page, its click not this one's.
  expect(
    withSignUpAttributionAsSent("/chat?ask=old&ft_gclid=NEW", {
      pathname: "/chat",
      search: "?ask=old&ft_gclid=OLD",
    }),
  ).toBe("/chat?ask=old&ft_gclid=NEW");
  // The same rest, but a click the router's own address doesn't have: another page.
  expect(
    withSignUpAttributionAsSent("/chat?ask=old", {
      pathname: "/chat",
      search: "?ask=old&ft_gclid=X",
    }),
  ).toBe("/chat?ask=old");
  expect(
    withSignUpAttributionAsSent("/chat?ask=old&ft_gclid=X", {
      pathname: "/chat",
      search: "?ask=old&ft_gclid=X&ft_utm_source=s",
    }),
  ).toBe("/chat?ask=old&ft_gclid=X");
});

test("with no browser address to read, the address is as the router wrote it", () => {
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

/*
 * A LANDING TOO LONG TO CARRY: five campaign tags of 150 Chinese characters (the website's own cap)
 * are 6,845 characters once encoded, past the 2,048 any return address may be. The gate takes the
 * click off first and keeps it in the tab for the sign-in screen; only the rest of the page is
 * parked, so the person lands back with no ft_ pair, and the hosted sign-in gets the click.
 */
const CHINESE_TAG = "春季促销人工智能代理".repeat(15);
const LONG_CLICK = {
  ft_utm_source: CHINESE_TAG,
  ft_utm_medium: CHINESE_TAG,
  ft_utm_campaign: CHINESE_TAG,
  ft_utm_term: CHINESE_TAG,
  ft_utm_content: CHINESE_TAG,
  ft_gclid: "Test_Click-1",
};
/**
 * Five such tags are 6,825 characters on the sign-in's address, over the click's 4,096: term and
 * content go first, to 30 characters, then the other three to the longest shared length that fits
 * (128, 4,094 written). No tag is left out, and the click id is kept whole.
 */
const fittedLongClick = {
  ft_utm_source: CHINESE_TAG.slice(0, 128),
  ft_utm_medium: CHINESE_TAG.slice(0, 128),
  ft_utm_campaign: CHINESE_TAG.slice(0, 128),
  ft_utm_term: CHINESE_TAG.slice(0, 30),
  ft_utm_content: CHINESE_TAG.slice(0, 30),
  ft_gclid: "Test_Click-1",
};
/** "GET <address> HTTP/1.1" and its CRLF, as the browser sends it. */
const requestLine = (address: string) => 4 + sentLength(address) + 9 + 2;
/** The click as it is written on the hosted sign-in's address. */
const written = (fields: Record<string, string>) =>
  Object.entries(fields).reduce(
    (length, [name, value]) =>
      length + 1 + name.length + 1 + encodeURIComponent(value).length,
    0,
  );

/** What the gate does with a landing, as `_authed.tsx` does it, on this test's origin. */
function gate(landing: string) {
  const apart = signUpClickApart(landing, ORIGIN);
  const next = signInReturnPath(fittedReturnPath(apart.path, ORIGIN));
  keepSignUpClick(resumeUrlFor(ORIGIN, undefined, next), apart.attribution);
  return { next, resumeUrl: resumeUrlFor(ORIGIN, undefined, next) };
}

test("a landing too long to carry: the gate takes the click off, bounded, and only the rest of the page goes on", () => {
  expect(CHINESE_TAG).toHaveLength(150);
  const landing = `/chat?ask=hello&${new URLSearchParams({ ...LONG_CLICK, ft_hutk: HUTK, ft_download_id: "d".repeat(65) })}#top`;
  expect(landing.length).toBeGreaterThan(6800);
  const apart = signUpClickApart(landing, ORIGIN);
  expect(apart.path).toBe("/chat?ask=hello#top");
  // Fitted to the budget: all five tags kept, cut, and the click id whole.
  expect(apart.attribution).toEqual(fittedLongClick);
  // One tag of 2,000 or 3,000 characters: cut to 150; home left with nothing.
  expect(
    signUpClickApart(`/?ft_utm_term=${"t".repeat(2000)}&ft_gclid=G`, ORIGIN),
  ).toEqual({
    path: "/",
    attribution: { ft_utm_term: "t".repeat(150), ft_gclid: "G" },
  });
  expect(
    signUpClickApart(`/?ft_utm_term=${"t".repeat(3000)}`, ORIGIN).attribution,
  ).toEqual({ ft_utm_term: "t".repeat(150) });
  // A path a `?next=` won't take (over 2,000) though the address fits with the origin: taken off too.
  const justOver = `/?ft_gclid=G&ft_utm_term=${"t".repeat(1980)}`;
  expect(justOver.length).toBeGreaterThan(2000);
  expect(`${ORIGIN}${justOver}`.length).toBeLessThanOrEqual(2048);
  expect(signUpClickApart(justOver, ORIGIN).path).toBe("/");
  // Only a visitor cookie on a long landing: it comes off, and nothing is kept.
  expect(
    signUpClickApart(`/chat?ask=${"a".repeat(2100)}&ft_hutk=${HUTK}`, ORIGIN),
  ).toEqual({ path: `/chat?ask=${"a".repeat(2100)}` });
});

test("a landing short enough to carry keeps its click on the address, exactly as before", () => {
  for (const landing of [
    `/?${query()}`,
    `/chat?ask=hi&${query()}#top`,
    "/chat?ask=hi",
  ])
    expect(signUpClickApart(landing, ORIGIN)).toEqual({ path: landing });
  // A long landing with no click is the parked query's alone.
  const long = `/chat?ask=${"a".repeat(2100)}`;
  expect(signUpClickApart(long, ORIGIN)).toEqual({ path: long });
});

test("through the gate and the sign-in screen: the hosted sign-in gets the long landing's click, and the person comes back to the page with no ft_ pair", () => {
  // A long query of its own too, so the rest of the page is parked.
  const ask = "a".repeat(2100);
  const landing = `/chat?ask=${ask}&${new URLSearchParams({ ...LONG_CLICK, ft_hutk: HUTK })}`;
  const { next, resumeUrl } = gate(landing);
  // The page goes as its path with the rest of its query parked; the click is not in it.
  expect(next).toMatch(new RegExp(`^/chat\\?${PARKED_PARAM}=[0-9a-f]+$`));
  const href = signInLink(resumeUrl);
  expect(handedOn(href)).toEqual(fittedLongClick);
  expect(href.toString().includes(HUTK)).toBe(false);
  expect(href.searchParams.get("returnTo")).toBe(`${ORIGIN}${next}`);
  // Back from the sign-in on that address: the parked query comes back, and no ft_ pair with it.
  const before = `${window.location.pathname}${window.location.search}`;
  try {
    window.history.replaceState(null, "", next ?? "/");
    restoreParkedReturn();
    expect(window.location.pathname).toBe("/chat");
    expect(window.location.search).toBe(`?ask=${ask}`);
    expect(window.location.search.includes("ft_")).toBe(false);
  } finally {
    window.history.replaceState(null, "", before);
  }
});

test("home landed with only a click too long to carry: the sign-in returns to the origin and still gets the click", () => {
  const { next, resumeUrl } = gate(
    `/?ft_utm_term=${"t".repeat(2000)}&ft_gclid=G`,
  );
  expect(next).toBeUndefined();
  expect(resumeUrl).toBe(ORIGIN);
  const href = signInLink(resumeUrl);
  expect(handedOn(href)).toEqual({
    ft_utm_term: "t".repeat(150),
    ft_gclid: "G",
  });
  expect(href.searchParams.get("returnTo")).toBe(ORIGIN);
});

test("a kept click goes only to the sign-in returning where it was kept for, and only within the hour", () => {
  keepSignUpClick(`${ORIGIN}/chat`, { ft_gclid: "G" });
  expect(handedOn(signInLink(`${ORIGIN}/settings`))).toEqual({});
  cleanup();
  expect(handedOn(signInLink(`${ORIGIN}/chat`))).toEqual({ ft_gclid: "G" });
  // Reading it is all a screen does: it stays for the button.
  expect(keptSignUpClick(`${ORIGIN}/chat`)).toEqual({ ft_gclid: "G" });
  const now = keptClickDeps.now;
  try {
    keptClickDeps.now = () => Date.now() + 60 * 60_000 + 1;
    expect(keptSignUpClick(`${ORIGIN}/chat`)).toBeUndefined();
  } finally {
    keptClickDeps.now = now;
  }
  // The gate's next visit with no long click forgets it.
  keepSignUpClick(`${ORIGIN}/other`, undefined);
  expect(keptSignUpClick(`${ORIGIN}/chat`)).toBeUndefined();
});

test("a click on the address wins over a kept one, and a kept one is read without being used up, even drawn twice", () => {
  keepSignUpClick(ORIGIN, { ft_gclid: "Kept" });
  expect(
    signInLink(
      resumeUrlFor(ORIGIN, undefined, `/?${query()}`),
    ).searchParams.get("ft_gclid"),
  ).toBe(CLICK.ft_gclid);
  cleanup();
  // StrictMode draws the screen twice: the click is still there to hand on.
  expect(handedOn(signInLink(ORIGIN, true))).toEqual({ ft_gclid: "Kept" });
  expect(keptSignUpClick(ORIGIN)).toEqual({ ft_gclid: "Kept" });
});

test("the button leaves the kept click for Back and a second try; only a signed-in visit or the hour ends it", () => {
  keepSignUpClick(ORIGIN, { ft_gclid: "Kept" });
  const { getByRole } = render(
    <QueryClientProvider client={new QueryClient()}>
      <CloudSignIn resumeUrl={ORIGIN} />
    </QueryClientProvider>,
  );
  // The test stays on this page: the browser would leave for the hosted sign-in.
  const stay = (event: Event) => event.preventDefault();
  document.addEventListener("click", stay);
  try {
    fireEvent.click(getByRole("link", { name: CLOUD_SIGN_IN_ACTION }));
  } finally {
    document.removeEventListener("click", stay);
  }
  expect(keptSignUpClick(ORIGIN)).toEqual({ ft_gclid: "Kept" });
  // What the signed-in gate calls.
  forgetSignUpClick();
  expect(keptSignUpClick(ORIGIN)).toBeUndefined();
  cleanup();
  expect(handedOn(signInLink(ORIGIN))).toEqual({});
});

test("a click that can't be kept never leaves an older one in its place", () => {
  keepSignUpClick(`${ORIGIN}/chat`, { ft_gclid: "FIRST" });
  const storage = keptClickDeps.storage();
  if (!storage) throw new Error("no storage");
  const real = keptClickDeps.storage;
  try {
    // Full: every write refused, removing still allowed.
    keptClickDeps.storage = () =>
      ({
        getItem: (key: string) => storage.getItem(key),
        removeItem: (key: string) => storage.removeItem(key),
        setItem: () => {
          throw new DOMException("full", "QuotaExceededError");
        },
      }) as unknown as Storage;
    keepSignUpClick(`${ORIGIN}/chat`, { ft_gclid: "SECOND" });
    expect(keptSignUpClick(`${ORIGIN}/chat`)).toBeUndefined();
  } finally {
    keptClickDeps.storage = real;
  }
});

test("a click value a browser leaves bare on its address (a backslash) is written again percent-encoded, so the page and the click both go on", () => {
  const asSent = withSignUpAttributionAsSent(
    "/settings/api-keys?from=x&ft_utm_term=a%5Cb&ft_gclid=G",
    {
      pathname: "/settings/api-keys",
      search: "?from=x&ft_utm_term=a\\b&ft_gclid=G",
    },
  );
  expect(asSent).toBe("/settings/api-keys?from=x&ft_utm_term=a%5Cb&ft_gclid=G");
  expect(signInReturnPath(asSent)).toBe(asSent);
  // Values otherwise as the address carried them: a `+` is a space, `%2B` a plus, a bare name empty.
  expect(
    withSignUpAttributionAsSent(
      "/chat?ft_utm_campaign=Spring%20Sale%202027!&ft_utm_term=ai%2Bagents&ft_gclid=",
      {
        pathname: "/chat",
        search:
          "?ft_utm_campaign=Spring+Sale+2027%21&ft_utm_term=ai%2Bagents&ft_gclid",
      },
    ),
  ).toBe(
    "/chat?ft_utm_campaign=Spring%20Sale%202027!&ft_utm_term=ai%2Bagents&ft_gclid=",
  );
});

test("a kept click holds only the 15 fields, within their bounds, whatever else the tab's storage says", () => {
  const storage = keptClickDeps.storage();
  storage?.setItem(
    "openbot-sign-up-click",
    JSON.stringify({
      returnTo: ORIGIN,
      at: Date.now(),
      attribution: {
        ft_gclid: "G",
        ft_hutk: HUTK,
        returnTo: "https://evil.test",
        ft_fbclid: 42,
        ft_download_id: "d".repeat(65),
      },
    }),
  );
  expect(keptSignUpClick(ORIGIN)).toEqual({ ft_gclid: "G" });
  for (const broken of ["not json", "null", '{"returnTo":1}']) {
    storage?.setItem("openbot-sign-up-click", broken);
    expect(keptSignUpClick(ORIGIN)).toBeUndefined();
  }
  // Half of a character pair alone (only a hand-edited storage holds one): left out, never thrown on,
  // first, in the middle or last. A whole pair and plain text are kept.
  for (const [term, kept] of [
    ["a\uD800b", false],
    ["\uDC00a", false],
    ["a\uDC00", false],
    ["a\uDBFF", false],
    ["\uDE80\uD83D", false],
    ["a🚀b", true],
    ["plain", true],
  ] as const) {
    storage?.setItem(
      "openbot-sign-up-click",
      JSON.stringify({
        returnTo: ORIGIN,
        at: Date.now(),
        attribution: { ft_gclid: "G", ft_utm_term: term },
      }),
    );
    expect(keptSignUpClick(ORIGIN)).toEqual(
      kept ? { ft_gclid: "G", ft_utm_term: term } : { ft_gclid: "G" },
    );
    expect(() => signInLink(ORIGIN)).not.toThrow();
    cleanup();
  }
  // No storage at all: nothing kept, nothing read, nothing thrown.
  const real = keptClickDeps.storage;
  try {
    keptClickDeps.storage = () => null;
    keepSignUpClick(ORIGIN, { ft_gclid: "G" });
    expect(keptSignUpClick(ORIGIN)).toBeUndefined();
    forgetSignUpClick();
  } finally {
    keptClickDeps.storage = real;
  }
});

test("a click over its budget on the sign-in's address is fitted as open.bot fits its cookie, and one within it goes whole", () => {
  const tag = (length: number, character = "é") => character.repeat(length);
  // A click as long as open.bot's own cookie allows (about 3,800): whole.
  const atTheCookiesLimit = {
    ft_utm_source: "google",
    ft_utm_medium: tag(150),
    ft_utm_campaign: tag(150),
    ft_utm_term: tag(150),
    ft_utm_content: tag(150),
    ft_gclid: "Test_Click-1",
    ft_landing_path: "/download",
    ft_referrer_host: "search.example",
    ft_first_seen_at: "2026-12-01T10:00:00.000Z",
    ft_download_id: DOWNLOAD,
  };
  expect(written(atTheCookiesLimit)).toBeGreaterThan(3700);
  expect(written(atTheCookiesLimit)).toBeLessThanOrEqual(
    SIGN_UP_ATTRIBUTION_BUDGET,
  );
  expect(
    signUpClickApart(`/?${new URLSearchParams(atTheCookiesLimit)}`, ORIGIN)
      .attribution,
  ).toEqual(atTheCookiesLimit);
  // Five Chinese tags at open.bot's cap: within the budget, all five kept, the click id whole.
  expect(written(fittedLongClick)).toBeLessThanOrEqual(
    SIGN_UP_ATTRIBUTION_BUDGET,
  );
  expect(written(LONG_CLICK)).toBeGreaterThan(SIGN_UP_ATTRIBUTION_BUDGET);
  // The order: extra click ids first, then term and content (no shorter than 30), then all five.
  const { attribution: onlyIds } = withoutSignUpAttribution(
    `${ORIGIN}/?${new URLSearchParams({ ...LONG_CLICK, ft_fbclid: "F".repeat(256), ft_wbraid: "W" })}`,
  );
  expect(onlyIds?.ft_gclid).toBe("Test_Click-1");
  expect(onlyIds?.ft_wbraid).toBeUndefined();
  expect(onlyIds?.ft_fbclid).toBeUndefined();
  const { attribution: termAndContent } = withoutSignUpAttribution(
    `${ORIGIN}/?${new URLSearchParams({ ft_utm_source: "google", ft_utm_term: tag(150, "中"), ft_utm_content: tag(150, "中"), ft_utm_campaign: tag(150, "中"), ft_gclid: "G" })}`,
  );
  // 4,117 written: term and content cut to the longest shared length that fits; the rest whole.
  expect(termAndContent?.ft_utm_campaign).toBe(tag(150, "中"));
  expect(termAndContent?.ft_utm_term).toBe(termAndContent?.ft_utm_content);
  const cut = Array.from(termAndContent?.ft_utm_term ?? "").length;
  expect(cut).toBeGreaterThanOrEqual(30);
  expect(cut).toBeLessThan(150);
  expect(written(termAndContent ?? {})).toBeLessThanOrEqual(
    SIGN_UP_ATTRIBUTION_BUDGET,
  );
  expect(
    written({
      ...(termAndContent ?? {}),
      ft_utm_term: tag(cut + 1, "中"),
      ft_utm_content: tag(cut + 1, "中"),
    }),
  ).toBeGreaterThan(SIGN_UP_ATTRIBUTION_BUDGET);
  // Past the tags' floor: the landing path, the referrer, then the first-visit time go; a tag never does.
  const crowded = withoutSignUpAttribution(
    `${ORIGIN}/?${new URLSearchParams({ ...LONG_CLICK, ft_landing_path: `/${tag(511, "中")}`, ft_referrer_host: tag(512, "中"), ft_first_seen_at: tag(512, "中"), ft_download_id: DOWNLOAD })}`,
  ).attribution;
  expect(Object.keys(crowded ?? {}).sort()).toEqual(
    [...Object.keys(LONG_CLICK), "ft_download_id"].sort(),
  );
  for (const name of Object.keys(LONG_CLICK).filter((n) =>
    n.startsWith("ft_utm_"),
  ))
    expect(
      Array.from(crowded?.[name as keyof typeof crowded] ?? ""),
    ).toHaveLength(30);
  expect(written(crowded ?? {})).toBeLessThanOrEqual(
    SIGN_UP_ATTRIBUTION_BUDGET,
  );
});

test("a page whose address fits with the origin but whose path is longer than a ?next= takes is parked, never dropped", () => {
  // Home with 2,000 characters in its box and a short click: the click comes off, the rest is 2,006.
  const ask = "a".repeat(2000);
  const { next, resumeUrl } = gate(`/?ask=${ask}&ft_utm_campaign=spring-sale`);
  expect(next).toMatch(new RegExp(`^/\\?${PARKED_PARAM}=[0-9a-f]+$`));
  expect(handedOn(signInLink(resumeUrl))).toEqual({
    ft_utm_campaign: "spring-sale",
  });
  const before = `${window.location.pathname}${window.location.search}`;
  try {
    window.history.replaceState(null, "", next ?? "/");
    restoreParkedReturn();
    expect(window.location.search).toBe(`?ask=${ask}`);
  } finally {
    window.history.replaceState(null, "", before);
  }
  // A page with no click at the same length: parked too (it was dropped before, landing on home).
  expect(fittedReturnPath(`/?ask=${"b".repeat(2001)}`, ORIGIN)).toMatch(
    new RegExp(`^/\\?${PARKED_PARAM}=[0-9a-f]+$`),
  );
  expect(fittedReturnPath("/?ask=short", ORIGIN)).toBe("/?ask=short");
});

test("a kept click ends with its hour on a screen left open: the link is drawn again without it, and a click past it sends none", async () => {
  const now = keptClickDeps.now;
  try {
    // Kept 50 ms short of its hour.
    keptClickDeps.now = () => Date.now() - 60 * 60_000 + 50;
    keepSignUpClick(ORIGIN, { ft_gclid: "Kept" });
    keptClickDeps.now = now;
    expect(keptSignUpClickUntil(ORIGIN)?.until).toBeLessThan(Date.now() + 60);
    const { getByRole } = render(
      <QueryClientProvider client={new QueryClient()}>
        <CloudSignIn resumeUrl={ORIGIN} />
      </QueryClientProvider>,
    );
    const link = () => getByRole("link", { name: CLOUD_SIGN_IN_ACTION });
    expect(link().getAttribute("href")).toContain("ft_gclid=Kept");
    await act(() => new Promise((resolve) => setTimeout(resolve, 120)));
    expect(link().getAttribute("href")).not.toContain("ft_gclid");
  } finally {
    keptClickDeps.now = now;
  }
  cleanup();
  // At use: a middle-click or a right-click after the hour takes the address that holds then.
  for (const use of [
    (link: HTMLElement) =>
      fireEvent(link, new MouseEvent("auxclick", { bubbles: true, button: 1 })),
    (link: HTMLElement) => fireEvent.contextMenu(link),
  ]) {
    cleanup();
    keepSignUpClick(ORIGIN, { ft_gclid: "Kept" });
    const { getByRole } = render(
      <QueryClientProvider client={new QueryClient()}>
        <CloudSignIn resumeUrl={ORIGIN} />
      </QueryClientProvider>,
    );
    const link = getByRole("link", { name: CLOUD_SIGN_IN_ACTION });
    expect(link.getAttribute("href")).toContain("ft_gclid=Kept");
    try {
      keptClickDeps.now = () => Date.now() + 60 * 60_000 + 1;
      use(link);
      expect(link.getAttribute("href")).not.toContain("ft_gclid");
    } finally {
      keptClickDeps.now = now;
    }
  }
});

test("the hosted sign-in's whole address stays inside an 8 KiB request line at the worst the app allows", () => {
  // The longest return address, every character of it a percent-escape (each grows when encoded again).
  const returnTo =
    `${ORIGIN}/?q=${"%E4".repeat((2048 - ORIGIN.length - 4) / 3)}`.slice(
      0,
      2048,
    );
  expect(returnTo.length).toBeLessThanOrEqual(2048);
  const { attribution } = withoutSignUpAttribution(
    `${ORIGIN}/?${new URLSearchParams({ ...LONG_CLICK, ft_landing_path: `/${"中".repeat(500)}`, ft_referrer_host: "中".repeat(512), ft_first_seen_at: "中".repeat(512), ft_download_id: "中".repeat(64), ft_fbclid: "F".repeat(256) })}`,
  );
  const address = hostedSignInAddress(returnTo, undefined, attribution);
  // "GET " + address + " HTTP/1.1", as the browser sends it
  expect(requestLine(address)).toBeLessThanOrEqual(REQUEST_LINE_MAX);
  expect(attribution?.ft_gclid).toBe("Test_Click-1");
});

test("OpenBot Cloud is read from the sign-in screen's own answer, tried once more after a failure; two failures read as not", async () => {
  let calls = 0;
  const failingThen = (answers: (boolean | Error)[]) => async () => {
    const answer = answers[calls++];
    if (answer instanceof Error) throw answer;
    return answer;
  };
  expect(
    await signsInThroughCloud(failingThen([new Error("offline"), true])),
  ).toBe(true);
  expect(calls).toBe(2);
  calls = 0;
  expect(
    await signsInThroughCloud(
      failingThen([new Error("offline"), new Error("offline"), true]),
    ),
  ).toBe(false);
  expect(calls).toBe(2);
  calls = 0;
  expect(await signsInThroughCloud(failingThen([false]))).toBe(false);
  expect(calls).toBe(1);
});

test("the click's budget counts what the browser sends: an apostrophe goes as %27", () => {
  expect(sentLength("a'b")).toBe(5);
  // Under the budget as written, over it as sent: fitted.
  const tags = {
    ft_utm_source: "é".repeat(150),
    ft_utm_medium: "é".repeat(150),
    ft_utm_campaign: "é".repeat(150),
    ft_utm_term: "é".repeat(150),
    ft_utm_content: "'".repeat(150),
    ft_gclid: "G",
  };
  expect(written(tags)).toBeLessThanOrEqual(SIGN_UP_ATTRIBUTION_BUDGET);
  const { attribution } = withoutSignUpAttribution(
    `${ORIGIN}/?${new URLSearchParams(tags)}`,
  );
  const asSent = Object.entries(attribution ?? {}).reduce(
    (length, [name, value]) =>
      length + 2 + name.length + sentLength(encodeURIComponent(value)),
    0,
  );
  expect(asSent).toBeLessThanOrEqual(SIGN_UP_ATTRIBUTION_BUDGET);
  expect(attribution?.ft_utm_content).not.toBe("'".repeat(150));
  expect(attribution?.ft_gclid).toBe("G");
});

test("beside the longest return address the browser could send, the click takes only the room left, and the sign-in's request line still fits", () => {
  // 2,048 characters of apostrophes in the path: each one goes as %27 once encoded inside returnTo.
  const returnTo = `${ORIGIN}/${"'".repeat(2048 - ORIGIN.length - 1)}`;
  const { attribution } = withoutSignUpAttribution(
    `${ORIGIN}/?${new URLSearchParams(LONG_CLICK)}`,
  );
  const address = hostedSignInAddress(returnTo, undefined, attribution);
  expect(requestLine(address)).toBeLessThanOrEqual(REQUEST_LINE_MAX);
  expect(new URL(address, ORIGIN).searchParams.get("ft_gclid")).toBe(
    "Test_Click-1",
  );
  // A crafted click that can't fit even at its floor: the first valid click id alone goes.
  const crowded = withoutSignUpAttribution(
    `${ORIGIN}/?${new URLSearchParams({ ...LONG_CLICK, ft_utm_source: "\u{1F680}".repeat(150), ft_utm_medium: "\u{1F680}".repeat(150), ft_utm_campaign: "\u{1F680}".repeat(150), ft_utm_term: "\u{1F680}".repeat(150), ft_utm_content: "\u{1F680}".repeat(150), ft_download_id: "中".repeat(64), ft_landing_path: `/${"中".repeat(500)}` })}`,
  ).attribution;
  const tight = new URL(
    hostedSignInAddress(returnTo, undefined, crowded),
    ORIGIN,
  );
  expect(requestLine(`${tight.pathname}${tight.search}`)).toBeLessThanOrEqual(
    REQUEST_LINE_MAX,
  );
  // The download id and the path go first; the tags, at their floor, and the click id still fit.
  const sentNames = [...tight.searchParams.keys()].filter(
    (name) => name !== "returnTo",
  );
  expect(sentNames).not.toContain("ft_download_id");
  expect(sentNames).not.toContain("ft_landing_path");
  expect(sentNames.filter((name) => name.startsWith("ft_utm_"))).toHaveLength(
    5,
  );
  expect(tight.searchParams.get("ft_gclid")).toBe("Test_Click-1");
  expect(tight.searchParams.get("returnTo")).toBe(returnTo);
});

test("the review's case: five tags of Chinese and apostrophes beside a page with a 221-character Chinese ask still fit a request line as sent", () => {
  const tag = "春'".repeat(75);
  expect(tag).toHaveLength(150);
  const fields = {
    ft_utm_source: tag,
    ft_utm_medium: tag,
    ft_utm_campaign: tag,
    ft_utm_term: tag,
    ft_utm_content: tag,
    ft_gclid: "Test_Click-1",
  };
  const { attribution } = withoutSignUpAttribution(
    `${ORIGIN}/?${new URLSearchParams(fields)}`,
  );
  const returnTo = `${ORIGIN}/?ask=${encodeURIComponent("春".repeat(221))}`;
  const address = hostedSignInAddress(returnTo, undefined, attribution);
  expect(requestLine(address)).toBeLessThanOrEqual(REQUEST_LINE_MAX);
  expect(new URL(address, ORIGIN).searchParams.get("ft_gclid")).toBe(
    "Test_Click-1",
  );
});

test("the review's last cases: the request line's CRLF counts, and a download id goes before any tag that fits", () => {
  // A return to /?ask=hi with 1,358 apostrophes in its fragment beside five 150-character 春 tags.
  const returnTo = `${ORIGIN}/?ask=hi#${"'".repeat(1358)}`;
  const { attribution } = withoutSignUpAttribution(
    `${ORIGIN}/?${new URLSearchParams({ ft_utm_source: "春".repeat(150), ft_utm_medium: "春".repeat(150), ft_utm_campaign: "春".repeat(150), ft_utm_term: "春".repeat(150), ft_utm_content: "春".repeat(150), ft_gclid: "G" })}`,
  );
  const address = hostedSignInAddress(returnTo, undefined, attribution);
  expect(requestLine(address)).toBeLessThanOrEqual(REQUEST_LINE_MAX);
  // Five emoji tags, a 196-character click id and a download id beside a long fragment: the
  // download id goes, the five tags (cut) and the click id stay.
  // 1,987 apostrophes leave 2,133 characters of room: the tags at their floor and the click id
  // take 2,082, the download id would make it 2,134.
  const longReturn = `${ORIGIN}/?ask=hi#${"'".repeat(1987)}`;
  const crowded = withoutSignUpAttribution(
    `${ORIGIN}/?${new URLSearchParams({ ft_utm_source: "\u{1F680}".repeat(150), ft_utm_medium: "\u{1F680}".repeat(150), ft_utm_campaign: "\u{1F680}".repeat(150), ft_utm_term: "\u{1F680}".repeat(150), ft_utm_content: "\u{1F680}".repeat(150), ft_gclid: "g".repeat(196), ft_download_id: DOWNLOAD })}`,
  ).attribution;
  const sent = new URL(
    hostedSignInAddress(longReturn, undefined, crowded),
    ORIGIN,
  );
  expect(requestLine(`${sent.pathname}${sent.search}`)).toBeLessThanOrEqual(
    REQUEST_LINE_MAX,
  );
  const names = [...sent.searchParams.keys()];
  expect(names).toContain("ft_gclid");
  expect(names.filter((name) => name.startsWith("ft_utm_"))).toHaveLength(5);
  expect(names).not.toContain("ft_download_id");
  expect(sent.searchParams.get("ft_gclid")).toBe("g".repeat(196));
});
