import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { artifactsHostOrganization } from "@/artifacts-host/boot";

beforeAll(() => {
  if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
});
afterAll(async () => {
  if (GlobalRegistrator.isRegistered) await GlobalRegistrator.unregister();
});

/**
 * The mark the artifacts host serves the app's page with, read the way main.tsx reads it. The server
 * writes it (server/src/artifacts/host/routes.ts, VIEWER_SURFACE_META): the surface, and the
 * artifact's organization only for somebody who may already see the artifact.
 */
const page = (head: string) =>
  new DOMParser().parseFromString(
    `<!doctype html><html><head>${head}</head><body></body></html>`,
    "text/html",
  );

test("the app's own page is not the artifacts host", () => {
  expect(artifactsHostOrganization(page(""))).toBeUndefined();
  expect(
    artifactsHostOrganization(
      page('<meta name="openbot:surface" content="something-else">'),
    ),
  ).toBeUndefined();
});

test("the artifacts host names the organization to somebody who may see the artifact", () => {
  expect(
    artifactsHostOrganization(
      page(
        '<meta name="openbot:surface" content="artifact-viewer" data-organization="org_123">',
      ),
    ),
  ).toBe("org_123");
});

test("the artifacts host names none to anybody else, and is still the artifacts host", () => {
  expect(
    artifactsHostOrganization(
      page('<meta name="openbot:surface" content="artifact-viewer">'),
    ),
  ).toBeNull();
  expect(
    artifactsHostOrganization(
      page(
        '<meta name="openbot:surface" content="artifact-viewer" data-organization="  ">',
      ),
    ),
  ).toBeNull();
});
