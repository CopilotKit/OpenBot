/**
 * Where updates go, on the phone (src/update-routes.ts), names the web app's kinds of update in its words and order
 * (app/src/components/settings/update-routing.tsx), and addresses an admin's connector requests as the web app does.
 */
import { expect, test } from "bun:test";
import * as web from "../../app/src/components/settings/update-routing";
import * as phone from "../src/update-routes";

test("the same kinds of update, and the new design lists them in the web app's order", () => {
  expect(phone.UPDATE_KINDS.map((each) => each.kind).sort()).toEqual(
    [...web.UPDATE_KINDS].sort(),
  );
  expect(phone.DESIGN_ORDER).toEqual([...web.UPDATE_KINDS]);
  for (const kind of web.UPDATE_KINDS)
    expect(phone.kindNamed(kind)?.description).toBe(
      web.KIND_LABEL[kind].description,
    );
});

test("an admin's connector requests have the web app's address", () => {
  expect(phone.CONNECTOR_REQUESTS).toBe(web.CONNECTOR_REQUESTS);
  expect(phone.kindNamed(web.CONNECTOR_REQUESTS)).toBeNull();
});

// Known difference: the web is the reference; see the phonecopies report.
test.failing("each kind of update is called what the web app calls it", () => {
  for (const kind of web.UPDATE_KINDS)
    expect(phone.kindNamed(kind)?.title).toBe(web.KIND_LABEL[kind].title);
});

// Known difference: the web is the reference; see the phonecopies report.
test.failing("today's design lists the kinds in the web app's order", () => {
  expect(phone.UPDATE_KINDS.map((each) => each.kind)).toEqual([
    ...web.UPDATE_KINDS,
  ]);
});
