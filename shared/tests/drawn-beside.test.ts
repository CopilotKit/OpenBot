import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { isDecisionTool } from "../decision-tools";
import {
  asksThePersonOnly,
  asksThePersonOnlySaid,
  ownToolLabel,
} from "../tool-name";
import { drawnTooEarly, type StepCall } from "../tool-steps";

setDefaultTimeout(15_000);

/**
 * A DRAWING ASKED FOR BESIDE A CALL THAT ONLY ASKS THE PERSON IS DRAWN.
 *
 * Seen on a job: its one step drew a table of tonight's seats and asked the person to take over its
 * browser to sign in. The same-step rule answered the table "not drawn", so it showed nowhere, in
 * the job's thread or where the job was asked for, unless the model happened to draw it again after
 * the person handed the browser back. The request for help reads nothing the table was made from.
 *
 * Which tools only ask the person is said with each tool, where it is defined (`shared/tool-name.ts`),
 * and unsaid is held to the rule. So a new tool that waits on the person must say which it is, and a
 * tool that reads data can never slip out of the rule by its name.
 */

const call = (id: string, name: string): StepCall => ({
  id,
  function: { name },
});
const COMPONENTS = new Set(["showTable", "showBarChart", "askApproval"]);
const isComponent = (name: string) => COMPONENTS.has(name);

/**
 * The words a tool that waits on the person is named in: it asks them, or waits for them ("Asking
 * you for help", "Waiting for you to sign in", "Asking which task you mean").
 */
const waitsOnThePerson = (name: string) =>
  /^(Asking|Waiting for|Pausing to check with)\b.*\byou\b/.test(
    ownToolLabel(name, true) ?? "",
  );

describe("which tools only ask the person", () => {
  test("every tool that waits on the person says whether it only asks them", () => {
    const said = asksThePersonOnlySaid();
    const silent = Object.keys(said).filter(
      (name) =>
        (waitsOnThePerson(name) || isDecisionTool(name)) &&
        said[name] === undefined,
    );
    expect(silent).toEqual([]);
  });

  test("only the computer's requests to the person do; asking the person a question does not", () => {
    const only = Object.entries(asksThePersonOnlySaid())
      .filter(([, value]) => value === true)
      .map(([name]) => name)
      .sort();
    expect(only).toEqual([
      "computer_request_help",
      "computer_request_secret",
      "computer_request_sign_in",
    ]);
    // What the person answers is something a drawing beside the question could only have guessed.
    expect(asksThePersonOnly("ask_person")).toBe(false);
    // A connected Bot's own tool is not OpenBot's to vouch for, whatever it is called.
    expect(asksThePersonOnly("request_help")).toBe(false);
  });
});

describe("the same-step rule", () => {
  test("a table beside a request for the person's help is drawn", () => {
    for (const request of [
      "computer_request_help",
      "computer_request_secret",
      "computer_request_sign_in",
    ])
      expect(
        drawnTooEarly(
          [call("table", "showTable"), call("help", request)],
          isComponent,
        ),
      ).toEqual(new Set());
  });

  test("a table beside anything that reads, or asks the person a question, is still held back", () => {
    for (const other of [
      "web_search",
      "computer_read",
      "ask_person",
      "request_help",
    ])
      expect(
        drawnTooEarly(
          [call("table", "showTable"), call("other", other)],
          isComponent,
        ),
      ).toEqual(new Set(["table"]));
    // A request for help does not let a read beside it through either.
    expect(
      drawnTooEarly(
        [
          call("table", "showTable"),
          call("help", "computer_request_help"),
          call("read", "computer_read"),
        ],
        isComponent,
      ),
    ).toEqual(new Set(["table"]));
  });
});
