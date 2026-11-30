import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import {
  CopilotKitCore,
  CopilotKitProvider,
  useCopilotKit,
} from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { signOutMutationOptions } from "@/lib/auth/mutations";
import {
  forgetAgents,
  KEPT_AGENTS,
  type KeptAgentKey,
  keptAgent,
  useKeptAgent,
} from "@/lib/copilot/kept-agents";
import { setCurrentOrganization } from "@/lib/organizations/current";

/**
 * Each conversation's agent, kept while the person goes elsewhere, so going back to it resumes its
 * thread instead of replaying all of it (conversation-resume.test.tsx shows that in a browser). An
 * agent belongs to one person in one organization: signing out and working in another organization
 * let every one go, out of the SDK's registry too.
 *
 * Against the SDK's own core, which is what registers a conversation's agent.
 */

const core = () => new CopilotKitCore({});
/** Whether the SDK's registry holds an agent under this local id. */
const registered = (copilotkit: CopilotKitCore, agentId: string) =>
  Object.hasOwn(copilotkit.agents, agentId);
const key = (threadId: string, overrides: Partial<KeptAgentKey> = {}) => ({
  person: "dana",
  organization: "org-1",
  runtimeAgentId: "design-bot",
  threadId,
  ...overrides,
});

beforeAll(() => GlobalRegistrator.register());
afterAll(() => GlobalRegistrator.unregister());
afterEach(() => {
  forgetAgents();
  setCurrentOrganization("default");
});

describe("keptAgent", () => {
  test("hands back the agent the conversation had, still registered, with its thread", () => {
    const copilotkit = core();
    const first = keptAgent(copilotkit, key("thread-a"), "channel:a");
    const again = keptAgent(copilotkit, key("thread-a"), "channel:a");

    expect(again).toBe(first);
    expect(copilotkit.agents["channel:a"]).toBe(first);
    expect(first.threadId).toBe("thread-a");
  });

  test("a different Bot, thread, organization or person is a different agent", () => {
    const copilotkit = core();
    const first = keptAgent(copilotkit, key("thread-a"), "channel:a");

    expect(keptAgent(copilotkit, key("thread-b"), "channel:b")).not.toBe(first);
    for (const other of [
      key("thread-a", { runtimeAgentId: "notes-bot" }),
      key("thread-a", { organization: "org-2" }),
    ])
      expect(keptAgent(copilotkit, other, "channel:a")).not.toBe(first);
  });

  test("another person is never handed this person's agents, which are let go", () => {
    const copilotkit = core();
    keptAgent(copilotkit, key("thread-a"), "channel:a");
    const kept = keptAgent(copilotkit, key("thread-b"), "channel:b");

    const theirs = keptAgent(
      copilotkit,
      key("thread-b", { person: "sam" }),
      "channel:b",
    );

    expect(theirs).not.toBe(kept);
    expect(registered(copilotkit, "channel:a")).toBe(false);
  });

  test("fresh lets the kept agent go and registers a new one in its place", () => {
    const copilotkit = core();
    const first = keptAgent(copilotkit, key("thread-a"), "channel:a");
    const fresh = keptAgent(copilotkit, key("thread-a"), "channel:a", {
      fresh: true,
    });

    expect(fresh).not.toBe(first);
    expect(copilotkit.agents["channel:a"]).toBe(fresh);
  });

  test(`keeps the ${KEPT_AGENTS} conversations opened most recently, and lets the oldest go from the registry`, () => {
    const copilotkit = core();
    const oldest = keptAgent(copilotkit, key("thread-0"), "channel:0");
    for (let index = 1; index <= KEPT_AGENTS; index += 1)
      keptAgent(copilotkit, key(`thread-${index}`), `channel:${index}`);

    expect(registered(copilotkit, "channel:0")).toBe(false);
    expect(keptAgent(copilotkit, key("thread-0"), "channel:0")).not.toBe(
      oldest,
    );
  });
});

describe("letting the kept agents go", () => {
  test("signing out lets every one go, out of the registry", () => {
    const copilotkit = core();
    const a = keptAgent(copilotkit, key("thread-a"), "channel:a");
    keptAgent(copilotkit, key("thread-b"), "channel:b");

    // What the sign-out does once the server has signed the person out.
    signOutMutationOptions(new QueryClient()).onSuccess?.(
      { leaving: false },
      undefined,
      undefined,
      undefined as never,
    );

    expect(registered(copilotkit, "channel:a")).toBe(false);
    expect(registered(copilotkit, "channel:b")).toBe(false);
    // Opened again, the conversation starts with an agent of its own, as on a page just loaded.
    expect(keptAgent(copilotkit, key("thread-a"), "channel:a")).not.toBe(a);
  });

  test("working in another organization lets every one go, out of the registry", () => {
    setCurrentOrganization("org-1");
    const copilotkit = core();
    const a = keptAgent(copilotkit, key("thread-a"), "channel:a");

    setCurrentOrganization("org-2");

    expect(registered(copilotkit, "channel:a")).toBe(false);
    expect(keptAgent(copilotkit, key("thread-a"), "channel:a")).not.toBe(a);
  });

  test("a conversation still open when they all go keeps nothing, and its agent goes when it closes", () => {
    setCurrentOrganization("org-1");
    let copilotkit: CopilotKitCore | undefined;
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(CopilotKitProvider, null, children);
    const screen = renderHook(
      ({ person }: { person: string | undefined }) => {
        copilotkit = useCopilotKit().copilotkit;
        return useKeptAgent({
          agentId: "channel:a",
          runtimeAgentId: "design-bot",
          threadId: "thread-a",
          person,
          busyElsewhere: () => false,
          updates: [],
        }).agent;
      },
      { wrapper, initialProps: { person: "dana" as string | undefined } },
    );
    const opened = screen.result.current;
    if (!copilotkit) throw new Error("no core");
    expect(keptAgent(copilotkit, key("thread-a"), "channel:a")).toBe(opened);

    // Signed out with the conversation on screen, which draws once more before it closes.
    signOutMutationOptions(new QueryClient()).onSuccess?.(
      { leaving: false },
      undefined,
      undefined,
      undefined as never,
    );
    act(() => screen.rerender({ person: undefined }));
    const meanwhile = screen.result.current;
    expect(meanwhile).not.toBe(opened);
    expect(registered(copilotkit, "channel:a")).toBe(true);

    screen.unmount();
    // Nothing of it was kept, and its agent left the registry with it.
    expect(registered(copilotkit, "channel:a")).toBe(false);
    expect(
      keptAgent(
        copilotkit,
        key("thread-a", { person: undefined }),
        "channel:a",
      ),
    ).not.toBe(meanwhile);
  });
});
