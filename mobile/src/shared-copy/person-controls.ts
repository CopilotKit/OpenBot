/**
 * Written by scripts/generate-mobile-shared.ts from shared/person-controls.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * The person's controls: what a person presses that must reach OpenBot at once, never held behind the
 * reads a screen asks for. A send (a new conversation, a message in a shared one, the main chat's open,
 * a subthread, the busy signal before a run), Stop (a task, a reply, a run, a hand-off, a computer),
 * Take over and Hand back, Allow and Deny, and an answer to a Bot's question.
 *
 * One list, read wherever a control is told from the rest: the phone lets a control through while it
 * waits out a refusal as too many (mobile/src/api/request.ts), and the web app sends every write it
 * didn't say can wait in places of its own (app/src/lib/request-lanes.ts).
 *
 * WHY. A Stop that lands late lets the Bot go on, and a send that waits makes the person think it
 * failed. A screen asks for dozens of reads as it opens; a press queued behind them, or refused along
 * with them, waited seconds on a slow server (reproduced locally, 2 Jan 2027). Browsers start their
 * high-priority requests at once and hold back only the rest (Chromium's resource scheduler), and
 * HTTP's priorities put what is urgent first (RFC 9218).
 *
 * Only the person's own presses, never what the app sends by itself on a timer: those are what a
 * refusal as too many exists to slow (a phone's push loop sent some 35,000 a minute on 4 Dec 2026).
 */

/** A control: its method and its address, the organization's part and each id matched as any one segment. */
export type PersonControl = { readonly method: string; readonly path: RegExp };

const ORG = String.raw`/api/v2/organizations/[^/]+`;
const ID = String.raw`[^/]+`;
const at = (method: string, rest: string): PersonControl => ({
  method,
  path: new RegExp(`^${rest}$`),
});

export const PERSON_CONTROLS: readonly PersonControl[] = [
  // Send.
  at("POST", `${ORG}/conversations`),
  at("POST", `${ORG}/conversations/${ID}/messages`),
  at("POST", `${ORG}/bots/${ID}/main-conversation`),
  at("POST", `${ORG}/conversations/${ID}/subthreads`),
  at("POST", `${ORG}/conversations/${ID}/signal-busy`),
  // Stop.
  at("POST", `${ORG}/tasks/${ID}/stop`),
  at("POST", `${ORG}/tasks/${ID}/redirect`),
  at("POST", `${ORG}/conversations/${ID}/messages/${ID}/stop`),
  at("POST", `${ORG}/conversations/${ID}/runs/${ID}/stop`),
  at("POST", `${ORG}/bots/${ID}/stop-handoff`),
  at("POST", `${ORG}/computers/stop`),
  at("POST", `${ORG}/people/${ID}/stop-computers`),
  at("POST", String.raw`/api/copilotkit/agent/${ID}/stop/${ID}`),
  // Take over and Hand back.
  at("POST", `${ORG}/conversations/${ID}/take-over`),
  at("POST", `${ORG}/conversations/${ID}/hand-back`),
  // Allow, Deny, and an answer.
  at("POST", `${ORG}/people/${ID}/approvals/${ID}/decide`),
  at("POST", `${ORG}/conversations/${ID}/approvals/${ID}/decide`),
  at("POST", `${ORG}/people/${ID}/requests/${ID}/answer`),
  at("POST", `${ORG}/paused-runs/${ID}/answer`),
];

/** Whether a request is one of the person's controls: its method, and its address without the query. */
export function isPersonControl(
  method: string | undefined,
  url: string,
): boolean {
  const verb = (method ?? "GET").toUpperCase();
  const path = (url.split("?")[0] ?? url).replace(/^[a-z]+:\/\/[^/]+/i, "");
  return PERSON_CONTROLS.some(
    (control) => control.method === verb && control.path.test(path),
  );
}
