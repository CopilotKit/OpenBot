/**
 * Where each kind of update goes, as Notifications says and changes it (../src/update-routes.ts), and when the morning
 * brief comes, as its row says it (../src/proactivity.ts): against the routes the server answers and the ways it offers.
 */
import { describe, expect, test } from "bun:test";
import { BRIEF_TIMES, briefSummary } from "../src/proactivity";
import {
  DESIGN_ORDER,
  kindNamed,
  nextRequestsRoute,
  nextRoute,
  requestsSummary,
  routeSummary,
  UPDATE_KINDS,
} from "../src/update-routes";

const OFFERED = [
  { id: "push", title: "Push" },
  { id: "slack", title: "Slack" },
  { id: "teams", title: "Microsoft Teams" },
  { id: "sms", title: "SMS" },
] as const;

describe("where a kind goes, as its row says it", () => {
  test("none is OpenBot only; each way it goes, in the order offered", () => {
    expect(routeSummary([], OFFERED)).toBe("OpenBot only");
    expect(routeSummary(["slack", "push"], OFFERED)).toBe("Push · Slack");
    expect(routeSummary("all", OFFERED)).toBe(
      "Push · Slack · Microsoft Teams · SMS",
    );
  });

  test("a way not set up here isn't said, though the person's choice names it", () => {
    expect(routeSummary(["slack"], [OFFERED[0]])).toBe("OpenBot only");
    expect(routeSummary("all", [OFFERED[0]])).toBe("Push");
    expect(routeSummary("all", [])).toBe("OpenBot only");
  });

  test("an admin's connector requests, with the ways the server names, email among them", () => {
    const channels = [
      { id: "push", title: "Push" },
      { id: "email", title: "Email" },
    ];
    expect(requestsSummary("all", channels)).toBe("Push · Email");
    expect(requestsSummary(["email"], channels)).toBe("Email");
    expect(requestsSummary([], channels)).toBe("OpenBot only");
  });
});

describe("one switch changes one way", () => {
  test("turning one on keeps the rest, and every way on is all again", () => {
    expect(nextRoute(["push"], "slack", true)).toEqual(["push", "slack"]);
    expect(nextRoute(["push", "slack", "teams"], "sms", true)).toBe("all");
  });

  test("turning one off from all names the rest", () => {
    expect(nextRoute("all", "push", false)).toEqual(["slack", "teams", "sms"]);
    expect(nextRoute(["push"], "push", false)).toEqual([]);
  });

  test("connector requests keep a way the phone doesn't know, as the server named it", () => {
    expect(nextRequestsRoute("all", ["push", "email"], "email", false)).toEqual(
      ["push", "slack", "teams", "sms"],
    );
    expect(
      nextRequestsRoute(
        ["push", "email", "slack", "teams"],
        ["push", "email"],
        "sms",
        true,
      ),
    ).toBe("all");
    expect(nextRequestsRoute("all", ["push", "pager"], "push", false)).toEqual([
      "email",
      "slack",
      "teams",
      "sms",
      "pager",
    ]);
  });
});

describe("the kinds", () => {
  test("the new design lists every kind today's screen sets, in its own order", () => {
    expect([...DESIGN_ORDER].sort()).toEqual(
      UPDATE_KINDS.map((each) => each.kind).sort(),
    );
    expect(DESIGN_ORDER).toEqual([
      "progress",
      "decision",
      "question",
      "attention",
    ]);
  });

  test("an address names a kind, or nothing", () => {
    expect(kindNamed("decision")?.title).toBe("Decisions");
    expect(kindNamed("appAccessRequest")).toBeNull();
    expect(kindNamed(undefined)).toBeNull();
  });
});

describe("the morning brief's row", () => {
  const plain = (text: string) => text.replace(/\s/g, " ");

  test("weekdays, every day, some days, and off", () => {
    expect(
      plain(
        briefSummary({
          enabled: true,
          time: "08:00",
          weekdays: [1, 2, 3, 4, 5],
        }),
      ),
    ).toBe("Weekdays · 8:00 AM");
    expect(
      plain(
        briefSummary({
          enabled: true,
          time: "07:30",
          weekdays: [7, 1, 2, 3, 4, 5, 6],
        }),
      ),
    ).toBe("Every day · 7:30 AM");
    expect(
      plain(briefSummary({ enabled: true, time: "13:05", weekdays: [3, 1] })),
    ).toBe("Mon, Wed · 1:05 PM");
    expect(
      briefSummary({
        enabled: false,
        time: "08:00",
        weekdays: [1, 2, 3, 4, 5],
      }),
    ).toBe("Off");
  });

  test("the times offered are the design's: every half hour from 6:00 to 11:00", () => {
    expect(BRIEF_TIMES).toEqual([
      "06:00",
      "06:30",
      "07:00",
      "07:30",
      "08:00",
      "08:30",
      "09:00",
      "09:30",
      "10:00",
      "10:30",
      "11:00",
    ]);
  });
});
