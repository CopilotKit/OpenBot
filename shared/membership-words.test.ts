import { describe, expect, test } from "bun:test";
import {
  listSaid,
  type MembershipEvent,
  membershipRuns,
  membershipSaid,
} from "./membership-words";

/**
 * A shared conversation's membership lines in the one set of words the web app and OpenBot Mobile
 * both say (the phone through its copy, mobile/src/shared-copy/membership-words.ts): every case the
 * two apps' own tests held, on the plain event either app reads its messages into.
 */

const who = {
  me: "p_ada",
  people: new Map([
    ["p_ada", "Ada"],
    ["p_grace", "Grace"],
    ["p_lin", "Lin"],
  ]),
  bots: new Map([["b_plan", "Planner"]]),
};

/** A membership line as the server writes it: what happened, and its own sentence. */
const line = (
  id: string,
  event: Omit<MembershipEvent, "text">,
  text = "Something changed.",
) => ({ id, event: { ...event, text } });
/** Any other line: a message, which ends a run. */
const said = (id: string) => ({ id, event: null });

const saidOf = (
  lines: Parameters<typeof membershipRuns>[0],
  id: string,
): string => membershipSaid(membershipRuns(lines).get(id) ?? [], who);

describe("runs", () => {
  test("back-to-back lines with the same action by the same person are one run; a message ends it", () => {
    const runs = membershipRuns([
      line("s1", { action: "added", actorId: "p_ada", personId: "p_grace" }),
      line("s2", { action: "added", actorId: "p_ada", personId: "p_lin" }),
      said("m1"),
      line("s3", { action: "added", actorId: "p_ada", personId: "p_lin" }),
      line("s4", { action: "bot_added", actorId: "p_grace", botId: "b_plan" }),
      line("s5", { action: "left", actorId: "p_lin" }),
    ]);
    expect([...runs.keys()]).toEqual(["s1", "s3", "s4", "s5"]);
    expect(runs.get("s1")?.length).toBe(2);
  });

  test("a hand-over, a start and an action the app doesn't know each stand alone", () => {
    const runs = membershipRuns([
      line("s1", {
        action: "owner_changed",
        actorId: "p_ada",
        personId: "p_grace",
      }),
      line("s2", {
        action: "owner_changed",
        actorId: "p_ada",
        personId: "p_lin",
      }),
      line("s3", { action: "renamed", actorId: "p_ada" }),
      line("s4", { action: "renamed", actorId: "p_ada" }),
    ]);
    expect([...runs.keys()]).toEqual(["s1", "s2", "s3", "s4"]);
  });
});

describe("words", () => {
  test("adds, Bots and leaving, naming the reader you", () => {
    const lines = [
      line("s1", { action: "added", actorId: "p_ada", personId: "p_grace" }),
      line("s2", { action: "added", actorId: "p_ada", personId: "p_lin" }),
      said("m1"),
      line("s3", { action: "bot_added", actorId: "p_grace", botId: "b_plan" }),
      line("s4", { action: "left", actorId: "p_lin" }),
      said("m2"),
      line("s5", { action: "removed", actorId: "p_grace", personId: "p_ada" }),
      said("m3"),
      line("s6", { action: "bot_removed", actorId: "p_ada", botId: "b_plan" }),
    ];
    expect(saidOf(lines, "s1")).toBe("You added Grace and Lin");
    expect(saidOf(lines, "s3")).toBe("Grace added Planner");
    expect(saidOf(lines, "s4")).toBe("Lin left");
    expect(saidOf(lines, "s5")).toBe("Grace removed you");
    expect(saidOf(lines, "s6")).toBe("You removed Planner");
  });

  /*
   * As it really is: whoever was taken out, left or was a Bot taken out is no longer in the
   * conversation, so not among the names the app has. Read from those alone the lines said "You
   * removed someone", "Someone left" and "a Bot no longer here" (end-to-end run, 16 Dec 2026).
   */
  test("someone or a Bot no longer in the conversation is still named, in the server's sentence", () => {
    const lines = [
      line(
        "s1",
        { action: "removed", actorId: "p_ada", personId: "p_ines" },
        "Ada removed Ines.",
      ),
      said("m1"),
      line("s2", { action: "left", actorId: "p_sam" }, "Sam Wu left."),
      said("m2"),
      line(
        "s3",
        { action: "bot_removed", actorId: "p_grace", botId: "b_courier" },
        "Grace removed Courier.",
      ),
      said("m3"),
      line(
        "s4",
        { action: "added", actorId: "p_ada", personId: "p_grace" },
        "Ada added Grace.",
      ),
      line(
        "s5",
        { action: "added", actorId: "p_ada", personId: "p_ines" },
        "Ada added Ines.",
      ),
    ];
    expect(saidOf(lines, "s1")).toBe("Ada removed Ines.");
    expect(saidOf(lines, "s2")).toBe("Sam Wu left.");
    expect(saidOf(lines, "s3")).toBe("Grace removed Courier.");
    // A run with anyone the app can't name is every line's own sentence.
    expect(saidOf(lines, "s4")).toBe("Ada added Grace. Ada added Ines.");
    for (const id of ["s1", "s2", "s3", "s4"])
      expect(saidOf(lines, id)).not.toMatch(/someone|no longer here/i);
  });

  test("a hand-over says who made whom the owner, and the server's sentence for somebody gone", () => {
    const lines = [
      line(
        "s1",
        { action: "owner_changed", actorId: "p_ada", personId: "p_grace" },
        "Ada made Grace the owner.",
      ),
      line(
        "s2",
        { action: "owner_changed", actorId: "p_grace", personId: "p_ada" },
        "Grace made Ada the owner.",
      ),
      line(
        "s3",
        { action: "owner_changed", actorId: "p_grace", personId: "p_ines" },
        "Grace made Ines the owner.",
      ),
      line(
        "s4",
        { action: "owner_changed", actorId: "p_grace" },
        "Grace handed it over.",
      ),
    ];
    expect(saidOf(lines, "s1")).toBe("You made Grace the owner");
    expect(saidOf(lines, "s2")).toBe("Grace made you the owner");
    expect(saidOf(lines, "s3")).toBe("Grace made Ines the owner.");
    expect(saidOf(lines, "s4")).toBe("Grace handed it over.");
  });

  test("a take-over says who took it over, naming the reader you, and stands alone", () => {
    const lines = [
      line(
        "s1",
        { action: "took_over", actorId: "p_ada" },
        "Ada took over this conversation.",
      ),
      line(
        "s2",
        { action: "took_over", actorId: "p_grace" },
        "Grace took over this conversation.",
      ),
      line(
        "s3",
        { action: "took_over", actorId: "p_ines" },
        "Ines took over this conversation.",
      ),
      line(
        "s4",
        { action: "took_over" },
        "Somebody took over this conversation.",
      ),
    ];
    expect([...membershipRuns(lines).keys()]).toEqual(["s1", "s2", "s3", "s4"]);
    expect(saidOf(lines, "s1")).toBe("You took over this conversation");
    expect(saidOf(lines, "s2")).toBe("Grace took over this conversation");
    // Somebody the app can't name now is said as the server says it.
    expect(saidOf(lines, "s3")).toBe("Ines took over this conversation.");
    expect(saidOf(lines, "s4")).toBe("Somebody took over this conversation.");
  });

  test("a start from another conversation, and an action the app doesn't know", () => {
    const lines = [
      line(
        "s1",
        { action: "started_from", actorId: "p_grace", startedFrom: "c0" },
        "Grace started this conversation.",
      ),
      said("m1"),
      line(
        "s2",
        { action: "started_from", startedFrom: "c0" },
        "This conversation was started from another one.",
      ),
      said("m2"),
      line(
        "s3",
        { action: "renamed", actorId: "p_ada" },
        "Ada renamed it Launch.",
      ),
    ];
    expect(saidOf(lines, "s1")).toBe(
      "Grace started this conversation from another one. Nothing said there is copied here.",
    );
    expect(saidOf(lines, "s2")).toBe(
      "This conversation was started from another one.",
    );
    expect(saidOf(lines, "s3")).toBe("Ada renamed it Launch.");
  });

  test("a list of names as a sentence says it", () => {
    expect(listSaid([])).toBe("");
    expect(listSaid(["Ada"])).toBe("Ada");
    expect(listSaid(["Ada", "Grace"])).toBe("Ada and Grace");
    expect(listSaid(["Ada", "Grace", "Lin"])).toBe("Ada, Grace and Lin");
  });
});
