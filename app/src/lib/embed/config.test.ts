import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  apiUrl,
  configureEmbed,
  embedConfig,
  resetEmbedForTests,
} from "./config";

const getAssertion = async () => "assertion";

beforeAll(() => GlobalRegistrator.register());
afterAll(() => GlobalRegistrator.unregister());

afterEach(() => {
  delete window.__OPENBOT_EMBED__;
  resetEmbedForTests();
});

test("a path is left alone when the app is not embedded", () => {
  expect(embedConfig()).toBeUndefined();
  expect(apiUrl("/api/v2/x")).toBe("/api/v2/x");
});

test("a configured base makes the path absolute", () => {
  configureEmbed({ apiBaseUrl: "https://openbot.example.com", getAssertion });
  expect(apiUrl("/api/v2/x")).toBe("https://openbot.example.com/api/v2/x");
});

test("a trailing slash on the base is allowed", () => {
  configureEmbed({ apiBaseUrl: "https://openbot.example.com/", getAssertion });
  expect(apiUrl("/api/v2/x")).toBe("https://openbot.example.com/api/v2/x");
});

test("a base with a path, query, or hash is refused", () => {
  for (const apiBaseUrl of [
    "https://openbot.example.com/path",
    "https://openbot.example.com?a=1",
    "https://openbot.example.com/#top",
  ]) {
    expect(() => configureEmbed({ apiBaseUrl, getAssertion })).toThrow();
  }
});

test("a base that is not http(s) is refused", () => {
  expect(() =>
    configureEmbed({ apiBaseUrl: "ftp://openbot.example.com", getAssertion }),
  ).toThrow();
  expect(() =>
    configureEmbed({ apiBaseUrl: "nonsense", getAssertion }),
  ).toThrow();
});

test("the window global is picked up", () => {
  window.__OPENBOT_EMBED__ = {
    apiBaseUrl: "https://openbot.example.com",
    getAssertion,
  };
  expect(embedConfig()?.apiBaseUrl).toBe("https://openbot.example.com");
  expect(apiUrl("/api/v2/x")).toBe("https://openbot.example.com/api/v2/x");
});

test("an invalid window global keeps refusing instead of falling back to standalone", () => {
  window.__OPENBOT_EMBED__ = {
    apiBaseUrl: "https://openbot.example.com/path",
    getAssertion,
  };
  expect(() => embedConfig()).toThrow();
  expect(() => embedConfig()).toThrow();
  expect(() => apiUrl("/api/v2/x")).toThrow();
  expect(() => apiUrl("/api/v2/x")).toThrow();

  const valid = { apiBaseUrl: "https://openbot.example.com", getAssertion };
  configureEmbed(valid);
  expect(embedConfig()).toBe(valid);
});

test("an http base is allowed only on a loopback address", () => {
  for (const apiBaseUrl of [
    "http://localhost:4000",
    "http://127.0.0.1:4000",
    "http://[::1]:4000",
  ]) {
    configureEmbed({ apiBaseUrl, getAssertion });
    expect(embedConfig()?.apiBaseUrl).toBe(apiBaseUrl);
  }
  for (const apiBaseUrl of [
    "http://openbot.example.com",
    "http://192.168.1.10:4000",
    "http://localhost.example.com",
  ]) {
    expect(() => configureEmbed({ apiBaseUrl, getAssertion })).toThrow(
      /loopback/,
    );
  }
});
