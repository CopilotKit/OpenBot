import { afterEach, expect, test } from "bun:test";
import {
  keepDraftPicks,
  readDraftPicks,
  savedDraftKey,
} from "../src/components/channels/composer/saved-draft";
import { authKeys } from "../src/lib/auth/queries";
import { setCurrentOrganization } from "../src/lib/organizations/current";
import { queryClient } from "../src/query-client";

/**
 * Who a draft is kept for stays known through a move between organizations, and only through one.
 *
 * A move drops every answer held for the organization left, the signed-in person's included, until
 * the gate reads them again in the new one (query-client.ts). Home's box, drawn again at once for the
 * new organization, read its draft in that moment and found nowhere to keep it: on staging (14 Dec
 * 2026) a draft of five files came back only after a reload. The browser test
 * (composer-draft-organization-switch-browser.test.tsx) drives the moves; this pins the rule.
 */
afterEach(() => {
  queryClient.clear();
  setCurrentOrganization(undefined);
});

test("a move to another organization keeps who is signed in, so its box has a draft to read", () => {
  setCurrentOrganization("northwind");
  queryClient.setQueryData(authKeys.currentUser(), { id: "dana" });
  expect(savedDraftKey("home")).toBe(
    "openbot:composer-draft:northwind:dana:home",
  );

  setCurrentOrganization("own");
  // The move dropped the person's answer for Northwind, and the new one has not answered yet.
  expect(queryClient.getQueryData(authKeys.currentUser())).toBeUndefined();
  expect(savedDraftKey("home")).toBe("openbot:composer-draft:own:dana:home");
});

test("signing out forgets who was signed in: nothing is kept for them after", () => {
  setCurrentOrganization("own");
  queryClient.setQueryData(authKeys.currentUser(), { id: "dana" });
  queryClient.clear();
  expect(savedDraftKey("home")).toBeUndefined();

  queryClient.setQueryData(authKeys.currentUser(), null);
  expect(savedDraftKey("home")).toBeUndefined();
});

test("another person signing in is who drafts are kept for from then on", () => {
  setCurrentOrganization("own");
  queryClient.setQueryData(authKeys.currentUser(), { id: "dana" });
  queryClient.setQueryData(authKeys.currentUser(), { id: "priya" });
  setCurrentOrganization("northwind");
  expect(savedDraftKey("home")).toBe(
    "openbot:composer-draft:northwind:priya:home",
  );
});

test("a model picked for an unsent message is only that person's, in that organization", () => {
  const model = { model: "claude-sonnet-5-5", effort: "high" };
  setCurrentOrganization("own");
  queryClient.setQueryData(authKeys.currentUser(), { id: "dana" });
  keepDraftPicks("home", { model });
  expect(readDraftPicks("home")).toEqual({ model });

  setCurrentOrganization("northwind");
  expect(readDraftPicks("home")).toEqual({});

  setCurrentOrganization("own");
  queryClient.setQueryData(authKeys.currentUser(), { id: "priya" });
  expect(readDraftPicks("home")).toEqual({});

  queryClient.setQueryData(authKeys.currentUser(), null);
  expect(readDraftPicks("home")).toEqual({});
});
