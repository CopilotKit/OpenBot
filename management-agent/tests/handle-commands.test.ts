import { describe, expect, test } from "bun:test";
import { HANDLED_COMMANDS_MAX } from "../src/state";
import { OTHER_INSTALL, commandHarness as setup } from "./command-harness";

describe("ManagementAgent.handleCommands", () => {
  test("a signed command id repeated in one reply runs once", async () => {
    const { agent, sign, patches } = await setup();
    const command = await sign({ id: "pause-1" });
    await agent.handleCommands([command, command]);
    expect(patches).toHaveLength(1);
  });

  test("a command rejected before it could run is not recorded as handled", async () => {
    const { agent, sign, patches } = await setup();
    const future = new Date("2026-11-19T12:30:00Z").toISOString();
    const early = await sign({ id: "pause-2", issuedAt: future });
    await agent.handleCommands([early]);
    expect(patches).toHaveLength(0);
    // The same id, correctly issued, still runs.
    await agent.handleCommands([await sign({ id: "pause-2" })]);
    expect(patches).toHaveLength(1);
  });

  test("a malformed command cannot pre-mark an id a later signed command uses", async () => {
    const { agent, sign, patches } = await setup();
    await agent.handleCommands([{ id: "pause-3", kind: "pause" }]);
    await agent.handleCommands([await sign({ id: "pause-3" })]);
    expect(patches).toHaveLength(1);
  });

  test("an expired command is recorded and answered once", async () => {
    const { agent, sign, patches, results } = await setup();
    const old = new Date("2026-11-19T11:00:00Z").toISOString();
    const expired = await sign({ id: "pause-4", expiresAt: old });
    await agent.handleCommands([expired]);
    await agent.handleCommands([expired]);
    expect(patches).toHaveLength(0);
    expect(results.map((result) => result.reason)).toEqual([
      "ignored: expired",
    ]);
  });

  test("a command signed for another install is never run", async () => {
    const { agent, sign, patches, results } = await setup();
    const theirs = await sign({ id: "pause-5", installId: OTHER_INSTALL });
    await agent.handleCommands([theirs]);
    expect(patches).toHaveLength(0);
    // Not answered, and its id not used up: it was never this install's.
    expect(results).toEqual([]);
    await agent.handleCommands([await sign({ id: "pause-5" })]);
    expect(patches).toHaveLength(1);
  });

  test("a command still in force is not run again however many commands came after it", async () => {
    const { agent, sign, patches, clock } = await setup();
    // Commands as every service has signed them so far, naming no install.
    const first = await sign({
      id: "pause-first",
      installId: undefined,
      expiresAt: new Date(clock.now.getTime() + 6 * 86_400_000).toISOString(),
    });
    await agent.handleCommands([first]);
    expect(patches).toHaveLength(1);
    // More commands than the 200 ids agents kept before, over a day.
    for (let index = 0; index < 250; index += 1) {
      clock.now = new Date(clock.now.getTime() + 5 * 60_000);
      await agent.handleCommands([
        await sign({ id: `pause-${index}`, installId: undefined }),
      ]);
    }
    expect(patches).toHaveLength(251);
    await agent.handleCommands([first]);
    expect(patches).toHaveLength(251);
  });

  test("ids are kept until their command expires, then let go", async () => {
    const { agent, sign, clock, state } = await setup();
    await agent.handleCommands([await sign({ id: "pause-short" })]);
    const ledger = () =>
      JSON.parse(state()["commands.json"] ?? "{}") as {
        handled: { id: string }[];
      };
    expect(ledger().handled.map((entry) => entry.id)).toEqual(["pause-short"]);
    clock.now = new Date(clock.now.getTime() + 60 * 60_000);
    await agent.handleCommands([await sign({ id: "pause-later" })]);
    expect(ledger().handled.map((entry) => entry.id)).toEqual(["pause-later"]);
  });

  test("once the service has cut over, a command naming no install is refused", async () => {
    const { agent, sign, patches, state } = await setup();
    const unbound = await sign({ id: "pause-unbound", installId: undefined });
    // Before the cut-over, as every agent has run them.
    await agent.handleCommands([unbound]);
    expect(patches).toHaveLength(1);
    // The service says so in a signed desired state (agent.tick), and the agent keeps it.
    await (
      agent as unknown as { keepBoundCommands(): Promise<void> }
    ).keepBoundCommands();
    expect(JSON.parse(state()["commands.json"] ?? "{}").boundCommands).toBe(
      true,
    );
    await agent.handleCommands([
      await sign({ id: "pause-unbound-2", installId: undefined }),
    ]);
    expect(patches).toHaveLength(1);
    await agent.handleCommands([await sign({ id: "pause-bound" })]);
    expect(patches).toHaveLength(2);
  });

  test("a full ledger refuses a new command rather than forget an id still in force", async () => {
    const { agent, sign, patches, results, state, clock } = await setup();
    const expiresAt = new Date(clock.now.getTime() + 86_400_000).toISOString();
    const handled = Array.from(
      { length: HANDLED_COMMANDS_MAX },
      (_, index) => ({
        id: `old-${index}`,
        expiresAt,
      }),
    );
    await agent.handleCommands([await sign({ id: "seed" })]);
    state()["commands.json"] = JSON.stringify({
      boundCommands: false,
      handled,
    });
    await agent.handleCommands([await sign({ id: "one-too-many" })]);
    expect(patches).toHaveLength(1);
    expect(results.at(-1)?.commandId).toBe("one-too-many");
    expect(results.at(-1)?.ok).toBe(false);
  });
});
