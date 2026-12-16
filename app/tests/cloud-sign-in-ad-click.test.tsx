import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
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
  withoutSignUpAttribution,
} from "@/lib/auth/hosted";
import { resumeUrlFor } from "@/lib/auth/resume";

/**
 * A visitor from an ad, on OpenBot Cloud's sign-in screen. open.bot's link brings them to this app
 * with the ad click on the address (`?utm_source=…&gclid=…&download_id=…&hutk=…`, only after they
 * allowed tracking on open.bot); the signed-in gate carries that address to the sign-in screen as
 * `?next=`, and the screen's `resumeUrlFor` makes it where sign-in brings them back.
 *
 * What must not regress:
 * - "Sign in or start a free trial" hands the click to the hosted sign-in as its own parameters,
 *   which the server keeps for a new account;
 * - the address they land back on carries none of it, and keeps the rest of the page they were on;
 * - with no click, the link is exactly what it was.
 */

const ORIGIN = "https://cloud.example.test";
const CLICK = {
  utm_source: "google",
  utm_medium: "cpc",
  utm_campaign: "openbot-brand-30day",
  gclid: "Cj0KCQiA-example",
  download_id: "6f1c1b2a-3d4e-4f50-8a6b-7c8d9e0f1a2b",
  hutk: "0123456789abcdef0123456789abcdef",
};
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

test("a visitor from an ad: the click goes to the hosted sign-in on its own, and they land back without it", () => {
  // Landed on home with the click: the gate sends them to /sign?next=/?utm_source=…
  const resumeUrl = resumeUrlFor(ORIGIN, undefined, `/?${query()}`);
  const href = signInLink(resumeUrl);
  expect(href.pathname).toBe(HOSTED_SIGN_IN_PATH);
  for (const [name, value] of Object.entries(CLICK))
    expect(href.searchParams.get(name)).toBe(name === "hutk" ? null : value);
  // Home with nothing left on it is the origin, as any other way home is.
  expect(href.searchParams.get("returnTo")).toBe(ORIGIN);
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
  expect(href.searchParams.get("gclid")).toBe(CLICK.gclid);
});

test("a value longer than the server keeps is left out of the link and off the return address", () => {
  const resumeUrl = resumeUrlFor(
    ORIGIN,
    undefined,
    `/?${query({ utm_content: "x".repeat(600), hutk: "h".repeat(65) })}`,
  );
  const href = signInLink(resumeUrl);
  expect(href.searchParams.has("utm_content")).toBe(false);
  expect(href.searchParams.has("hutk")).toBe(false);
  expect(href.searchParams.get("gclid")).toBe(CLICK.gclid);
  expect(href.searchParams.get("returnTo")).toBe(ORIGIN);
});

test("only a visitor cookie, or only values too long: nothing is handed on, and none of it stays on the return address", () => {
  for (const extra of [
    "hutk=0123456789abcdef0123456789abcdef",
    `utm_content=${"x".repeat(600)}`,
  ]) {
    const resumeUrl = resumeUrlFor(ORIGIN, undefined, `/chat?ask=hi&${extra}`);
    const href = signInLink(resumeUrl);
    const returnTo = new URL(href.searchParams.get("returnTo") ?? "");
    expect(returnTo.pathname).toBe("/chat");
    expect(returnTo.searchParams.get("ask")).toBe("hi");
    expect(returnTo.searchParams.has("hutk")).toBe(false);
    expect(returnTo.searchParams.has("utm_content")).toBe(false);
    expect(href.searchParams.has("hutk")).toBe(false);
    expect(href.searchParams.has("utm_content")).toBe(false);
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
