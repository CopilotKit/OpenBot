/**
 * EVERY REQUEST NAMES THE DEVICE'S ZONE.
 *
 * Found on OpenBot Cloud, 11 December 2026: most people had no time zone kept, so their morning brief
 * came at 08:00 UTC, midnight in California. Only a chat's run carried the device's zone, so someone
 * who opened their screens but never chatted there had none. Now every request the web app and
 * OpenBot Desktop's window send their own OpenBot names it (`OpenBot-Time-Zone`), through the one
 * place the browser talks to the API, and the server keeps it while the person has none.
 *
 * Not when embedded: the page then talks to an OpenBot on another origin, which may be older and
 * whose CORS would refuse a header it doesn't list.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  deviceTimeZone,
  TIME_ZONE_HEADER,
} from "@openbot/shared/person-time-zone";
import { client } from "../src/lib/client";
import { configureEmbed, resetEmbedForTests } from "../src/lib/embed/config";

const realFetch = globalThis.fetch;
let sent: { url: string; headers: Headers }[];

beforeEach(() => {
  sent = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    sent.push({ url: String(url), headers: new Headers(init?.headers) });
    return Response.json({ settings: {} });
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  resetEmbedForTests();
});

test("a request from the app names this device's zone", async () => {
  const zone = deviceTimeZone();
  expect(zone).toBeDefined();
  await client("/api/v2/organizations/default/people/me/morning-brief", {
    fallback: "Couldn't load your morning brief.",
  });
  expect(sent).toHaveLength(1);
  expect(sent[0]?.headers.get(TIME_ZONE_HEADER)).toBe(zone as string);
});

test("embedded on another origin, it names none", async () => {
  configureEmbed({
    apiBaseUrl: "https://openbot.example.com",
    getAssertion: async () => "host-assertion",
  });
  await client("/api/v2/organizations/default/people/me/morning-brief", {
    fallback: "Couldn't load your morning brief.",
  });
  expect(sent).toHaveLength(1);
  expect(sent[0]?.url).toStartWith("https://openbot.example.com/");
  expect(sent[0]?.headers.has(TIME_ZONE_HEADER)).toBe(false);
});
