/**
 * A turn whose draft was held once by the server's check on what a step sends or saves for people
 * (a person on no call, a time past the call's end), then made again from the transcript and saved,
 * in the history store's own dialect. Shared by held-for-check-browser.fixture.tsx.
 */

let made = 0;
function step(name: string, args: unknown, answer: string): unknown[] {
  made += 1;
  const id = `u1_call_${made}`;
  return [
    {
      id: `u1_a_${made}`,
      role: "assistant",
      content: null,
      toolCalls: [{ id, name, args: JSON.stringify(args) }],
    },
    { id: `u1_r_${made}`, role: "tool", toolCallId: id, content: answer },
  ];
}

/** What the server answers a held step with (plugins/grounding.ts). */
export const HELD_ANSWER = [
  "Held for a check, nothing was sent or saved: what this step sends or saves for people must come from this conversation, and these came from no tool result, read-back, helper's answer or message here:",
  "- Jun Sik Ha: a person named as speaking whom no transcript, result or message in this conversation names.",
  "- 23:30 (t=1410 in https://app.fireflies.ai/view/01M7K71PYE5P9SV7FWRWPKB318?t=1410): past the end of that call, which runs 19:40.",
  "Read each one back from its source, or take it out, then make this call again.",
  '[OpenBot grounding check, held:["speaker:jun sik ha","time:t:01M7K71PYE5P9SV7FWRWPKB318:1410"]]',
].join("\n");

export const HELD_TURN_DONE =
  "I drafted the Samsung follow-up to you: Boaz asked for the demo materials at 06:24.";

export function heldTurn(): unknown[] {
  made = 0;
  const draft = (body: string) => ({
    recipient_email: "david@example.com",
    subject: "Samsung follow-up",
    body,
  });
  return [
    {
      id: "u1",
      role: "user",
      content:
        "Draft a follow-up to each open question from last week's customer calls, to me, linking the moment in the call.",
    },
    ...step(
      "mcp__fireflies-mcp__fireflies_get_transcript",
      { transcriptId: "01M7K71PYE5P9SV7FWRWPKB318" },
      "Ran: read only, nothing was changed. 1 item came back.",
    ),
    ...step(
      "mcp__composio-gmail__GMAIL_CREATE_EMAIL_DRAFT",
      draft("Jun Sik Ha asked to see a working demo."),
      HELD_ANSWER,
    ),
    ...step(
      "mcp__composio-gmail__GMAIL_CREATE_EMAIL_DRAFT",
      draft("Boaz Levi asked for the materials from the demo (06:24)."),
      "Ran: the app made this change. It answered: id r8778306372637028004.",
    ),
    { id: "u1-done", role: "assistant", content: HELD_TURN_DONE },
  ];
}
