import { expect, test } from "bun:test";
import { openParts, routineParts } from "./routine-checklist";

test("code examples do not become checklist parts", () => {
  const instruction = [
    "1. Gather figures",
    "~~~text",
    "   ```markdown",
    "1. Example step",
    "2. Another example",
    "~~~",
    "2. Write the summary",
  ].join("\n");
  expect(routineParts(instruction)).toEqual([
    "Gather figures",
    "Write the summary",
  ]);
  expect(routineParts("Example:\n```\n1. Sample\n2. Sample\n```")).toEqual([]);
});

test("a fenced sample status does not close a real checklist part", () => {
  const said = "```\n1. Done\n```\n2. Done";
  expect(openParts(["Gather figures", "Write"], said)).toEqual([
    { number: 1, text: "Gather figures" },
  ]);
});
