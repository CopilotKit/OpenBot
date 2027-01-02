/**
 * An answer taken from the server's `deployment` that is read again because the server just said it
 * changed (a refusal for Bot Admin invalidates it) is never taken from a read begun before the change:
 * the answer is read afresh, and the fresh answer is the one shown.
 *
 * FOUND IN REVIEW (1 Jan 2027): every answer shares one read of the deployment, and an answer
 * invalidated while another answer's read was on its way joined that read, took the old answer and
 * kept it as fresh.
 *
 * The app's own query client and transport, to a stand-in server that holds the second read until told.
 */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryObserver } from "@tanstack/react-query";
import {
  attachmentLimitsQueryOptions,
  botAdminQueryOptions,
  deploymentKeys,
} from "@/lib/deployment/queries";
import { currentOrganizationId } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { DEPLOYMENT_PATH, deploymentBody } from "./admin-settings-api";

const NativeResponse = globalThis.Response;
const originalFetch = globalThis.fetch;

beforeAll(() => GlobalRegistrator.register({ url: "http://openbot.invalid/" }));
afterEach(() => {
  globalThis.fetch = originalFetch;
});
afterAll(() => GlobalRegistrator.unregister());

const settle = async () => {
  for (let turn = 0; turn < 50; turn += 1)
    await new Promise((resolve) => setTimeout(resolve, 0));
};

test("an answer invalidated while another answer's read is on its way is read afresh, and the fresh answer wins", async () => {
  let asked = 0;
  // Bot Admin is off in the first two reads, and on from the third: the server changed between.
  let answerSecond: () => void = () => {};
  globalThis.fetch = Object.assign(
    (input: Parameters<typeof fetch>[0]) => {
      const path = new URL(String(input), "http://openbot.invalid").pathname;
      if (path !== DEPLOYMENT_PATH)
        return Promise.resolve(NativeResponse.json({}, { status: 404 }));
      asked += 1;
      const before = NativeResponse.json({
        ...deploymentBody(),
        botAdmin: false,
      });
      if (asked === 1) return Promise.resolve(before);
      if (asked === 2)
        return new Promise<Response>((resolve) => {
          answerSecond = () => resolve(before);
        });
      return Promise.resolve(
        NativeResponse.json({ ...deploymentBody(), botAdmin: true }),
      );
    },
    { preconnect: () => undefined },
  );

  // A screen shows Bot Admin, read once: off.
  const showing = new QueryObserver(queryClient, botAdminQueryOptions());
  const stop = showing.subscribe(() => {});
  await settle();
  expect(asked).toBe(1);
  expect(showing.getCurrentResult().data).toBe(false);

  // Another answer reads the deployment, and the server holds that read.
  const other = queryClient.fetchQuery(attachmentLimitsQueryOptions());
  await settle();
  expect(asked).toBe(2);

  // The server says Bot Admin changed (a refusal): the answer is invalidated while that read is out.
  const invalidated = queryClient.invalidateQueries({
    queryKey: deploymentKeys.botAdmin(currentOrganizationId()),
  });
  await settle();
  // The read begun before the change lands, with what was true before it.
  answerSecond();
  await Promise.all([invalidated, other]);
  await settle();

  // A read was made after the change, and its answer is the one shown.
  expect(asked).toBe(3);
  expect(showing.getCurrentResult().data).toBe(true);
  stop();
  queryClient.clear();
});
