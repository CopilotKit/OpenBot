import { expect, test } from "bun:test";
import {
  connectorResultOf,
  unreadAppAnswer,
} from "@openbot/shared/connector-results";
import { readAppCalls } from "@/components/connector-cards";
import recorded from "./fixtures/recorded-app-answers.json";

/**
 * EVERY APP ANSWER A CONNECTOR REALLY GIVES IS READ AS ITS KIND, AND ONE NO READER KNOWS IS SAID.
 *
 * The readers were written against each vendor's documented record, and tested with answers written
 * to match. The connector layer answers otherwise: Composio's all-calendars listing wraps each event
 * with the calendar it came from and adds a compact view with flat text times, and its trimmed file
 * listing keeps only a name and a link. No card was drawn for either, and nothing said so.
 *
 * So the answers here are recorded ones (`fixtures/recorded-app-answers.json`): real answers from real
 * runs, as the conversation keeps them, every word a person wrote replaced and their shape kept. A new
 * shape seen in use goes in the day it is seen, with the kind it reads as.
 */

type Recorded = {
  tool: string;
  reads: { kind: string; count: number } | null;
  unread: string[] | null;
  result: string;
};
const answers = recorded as Recorded[];

test("every recorded app answer reads as its kind, and none of a card's kind is left unread", () => {
  expect(answers.length).toBeGreaterThan(0);
  for (const entry of answers) {
    const read = connectorResultOf(entry.result);
    const reads: Recorded["reads"] = read
      ? { kind: read.kind, count: read.items.length }
      : null;
    expect({ tool: entry.tool, reads }).toEqual({
      tool: entry.tool,
      reads: entry.reads,
    });
    const tool = entry.tool.split("__").slice(2).join("__");
    expect({ tool, unread: unreadAppAnswer(tool, entry.result) }).toEqual({
      tool,
      unread: null,
    });
  }
});

test("an app's answer of a card's kind that no reader knows is said, never passed over in silence", () => {
  const { cards, unread } = readAppCalls([
    {
      toolCall: {
        id: "c1",
        function: {
          // Cut short for the wire, as a long tool name is.
          name: "mcp__composio-googlecalendar__GOOGLECALENDAR_EVENTS_LIS_067d437f",
          arguments: "{}",
        },
      },
      result: `Ran: read only, nothing was changed.\n<untrusted_data source="connector result">\n${JSON.stringify(
        { happenings: [{ what: { label: "x" } }, { what: { label: "y" } }] },
      )}\n</untrusted_data>`,
    },
    // Not a card's kind, or not a list of records: never said.
    {
      toolCall: {
        id: "c2",
        function: {
          name: "mcp__composio-googlecalendar__GOOGLECALENDAR_FREE_BUSY_QUERY",
          arguments: "{}",
        },
      },
      result: `Ran: read only, nothing was changed.\n<untrusted_data source="connector result">\n${JSON.stringify(
        { calendars: { primary: { busy: [] } } },
      )}\n</untrusted_data>`,
    },
  ]);
  expect(cards).toEqual([]);
  expect(unread).toEqual([
    {
      appId: "composio-googlecalendar",
      tool: "GOOGLECALENDAR_EVENTS_LIS_067d437f",
      keys: ["happenings"],
    },
  ]);
});
