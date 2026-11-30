import { afterEach, expect, test } from "bun:test";
import { attachmentAddress } from "../src/lib/channels/attachments";
import { configureEmbed, resetEmbedForTests } from "../src/lib/embed/config";
import { fileAddress } from "../src/lib/markdown";
import { setCurrentOrganization } from "../src/lib/organizations/current";

afterEach(() => resetEmbedForTests());

const stored = "/api/attachments/abc?v=2";

test("embedded, an attachment loads from the configured API address", () => {
  setCurrentOrganization("org1");
  configureEmbed({
    apiBaseUrl: "https://openbot.example.com",
    getAssertion: async () => "a",
  });
  const address = attachmentAddress(stored);
  expect(
    address.startsWith("https://openbot.example.com/api/v2/organizations/"),
  ).toBe(true);
  expect(address.endsWith("/attachments/abc?v=2")).toBe(true);
});

test("not embedded, the address stays relative", () => {
  setCurrentOrganization("org1");
  expect(attachmentAddress(stored).startsWith("/api/v2/organizations/")).toBe(
    true,
  );
});

const apiPath = "/api/v2/organizations/o/attachments/a";

test("embedded, a file link goes to the configured API address", () => {
  configureEmbed({
    apiBaseUrl: "https://openbot.example.com",
    getAssertion: async () => "a",
  });
  expect(fileAddress(apiPath)).toBe(`https://openbot.example.com${apiPath}`);
});

test("not embedded, a file link stays relative", () => {
  expect(fileAddress(apiPath)).toBe(apiPath);
});
