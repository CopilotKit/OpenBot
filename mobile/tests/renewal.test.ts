/**
 * Renewing a hosted OpenBot's sign-in (src/renewal.ts): the in-app browser opens once for every request refused for
 * the same proof, whether their refusals arrive while the renewal is on its way or after it finished.
 */
import { expect, test } from "bun:test";
import { renewals, renewOnce } from "../src/renewal";

test("requests refused together share the renewal on its way", async () => {
  let opened = 0;
  const renew = async () => {
    opened += 1;
    await new Promise((resolve) => setTimeout(resolve, 5));
  };
  const sentAt = renewals();
  await Promise.all([renewOnce(renew, sentAt), renewOnce(renew, sentAt)]);
  expect(opened).toBe(1);
});

test("a request sent before a renewal that finished since is sent again without opening the browser again", async () => {
  let opened = 0;
  const renew = async () => {
    opened += 1;
  };
  const sentAt = renewals();
  await renewOnce(renew, sentAt);
  // The second request's refusal arrives only now, after the renewal it waited on is over.
  await renewOnce(renew, sentAt);
  expect(opened).toBe(1);
  // One sent after it, refused again, renews again.
  await renewOnce(renew, renewals());
  expect(opened).toBe(2);
});
