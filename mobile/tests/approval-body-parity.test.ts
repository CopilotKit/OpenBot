/**
 * Everything the web app's approval card shows under its question, the phone's card shows too: the files a share
 * would send, the message a share edits, a change's before and after and who it reaches, a routine's Run now, the
 * command a computer would run, what an app's action writes and where, and the screenshots it would send. Walked over
 * every kind of approval the web draws (app/src/components/approvals/approval-body.tsx), as the server sends each
 * (the generated ApprovalAction), against the phone's card (../src/approval-words.ts `approvalCard`, which the dock,
 * a chat, a shared conversation and Tasks draw through ../src/approval-lines.tsx).
 *
 * FOUND IN THE PHONE PARITY LIST (2 Jan 2027): a Bot's group reply that carries a file waits on its owner's "share
 * private information". The web's card shows the file as its card; the phone's showed the words alone, so the person
 * allowed a file they never saw. The phone's card was a hand copy of the web's rules, and each field the web added
 * after the copy was written (a share's files, the message an edit replaces, a change's rows in the dock, the
 * screenshots in the dock) never reached it.
 */
import { expect, test } from "bun:test";
import {
  approvalItemOf,
  actionSummary,
  approvalDetails,
  isAppToolAction,
} from "../../shared/tool-name";
import { commandOf } from "../../app/src/components/approvals/action-details";
import { withoutPictureNames } from "../../app/src/components/approvals/approval-pictures";
import { shareOf } from "../../app/src/components/approvals/share-details";
import {
  approvalChangeOf,
  changeRows,
} from "../../app/src/components/settings-tools/settings-change-card";
import { fileSize, kindLabel } from "../../app/src/lib/computers/sent-file";
import type { ApprovalAction } from "../src/api/generated/model";
import { approvalCard } from "../src/approval-words";

const action = (
  fields: Pick<ApprovalAction, "toolRef" | "scope"> & Partial<ApprovalAction>,
): ApprovalAction => ({
  botId: "general-assistant",
  effect: "write",
  threadId: "thread-1",
  ...fields,
});

const ATTACHMENT = "6888e790-0e95-409b-8116-90bd3aa0d8b6";
const SHOT = "7d1c0e2a-5b64-4d1f-9a0e-3c2b9f1e8a44";
const CHANNEL_ID = "C0CPQKJ2HTN";

/** Every kind of approval the web's card draws a body for, as the server sends it. */
const KINDS: Record<string, ApprovalAction> = {
  // A group reply that carries a file (app/tests/share-preview-files.test.tsx).
  "a share that sends a file": action({
    toolRef: "openbot/share_private_information",
    effect: "share_private",
    scope: "group:channel_group:members:6f0c",
    toolCallId: "group-post:m-1:general-assistant",
    args: {
      audience: "this group conversation",
      recipients: 2,
      contentDigest: "5b1e",
      preview: `I’ll create the CSV on my computer and send it here.\n\nSent [group-budget.csv](/api/attachments/${ATTACHMENT}).`,
      files: [
        {
          id: ATTACHMENT,
          name: "group-budget.csv",
          mimeType: "text/csv",
          sizeBytes: 96,
        },
      ],
    },
    target: { kind: "group", id: "channel_group" },
  }),
  "a share that sends files and no words": action({
    toolRef: "openbot/share_private_information",
    effect: "share_private",
    scope: "group:channel_group:members:6f0c",
    args: {
      audience: "this group conversation",
      recipients: 2,
      contentDigest: "77aa",
      files: [
        {
          id: "0b5f7a1e-2f0d-4c5e-8d8a-6a1f0c9e2b11",
          name: "board-deck.pdf",
          mimeType: "application/pdf",
          sizeBytes: 2_411_724,
        },
        {
          id: "4f2b9e6c-1a3d-4e7f-b5c8-9d0e1f2a3b4c",
          name: "chart.png",
          mimeType: "image/png",
          sizeBytes: 48_200,
        },
      ],
    },
    target: { kind: "group", id: "channel_group" },
  }),
  // A Slack edit asked about as a share: the message it replaces, by its first line (approval-item-details.fixture).
  "a share that edits a message": action({
    toolRef: "openbot/share_private_information",
    scope: `external:${CHANNEL_ID}`,
    args: {
      audience: "composio-slack: #bot-parity-testing",
      recipients: 0,
      contentDigest: "9f2c",
      preview: "*Pipeline update – week 50 (EB)*\n\n- S1 — Alignment (SQL): 35",
    },
    target: {
      kind: "external",
      id: CHANNEL_ID,
      item: { message: "Pipeline update – week 50 (EB)" },
    },
    policy: {
      behaviour: "ask",
      source: "default",
      reason: "Sharing private information with other people asks you first.",
    },
  }),
  "work handed to another person's Bot": action({
    toolRef: "openbot/share_private_information",
    scope: "handoff:1Mt7tF67ptV6GXI3SaG6ZWuKXJ8TZ4si",
    args: {
      audience: "Sam Rivera's Bot “Pipeline”",
      recipients: 1,
      contentDigest: "c0de",
      preview:
        "Compare EMEA pipeline against Q3 and list the renewals under $5k.",
      handOff: "Pipeline comparison",
    },
    target: { kind: "handoff", id: "1Mt7tF67ptV6GXI3SaG6ZWuKXJ8TZ4si" },
  }),
  // Sending: a Gmail draft by its id, described by the server (`target.item`).
  "sending an email draft": action({
    toolRef: "composio-gmail/GMAIL_SEND_DRAFT",
    scope: "composio-gmail",
    args: { user_id: "me", draft_id: "r-3635166802825465024" },
    target: {
      serverId: "composio-gmail",
      toolName: "GMAIL_SEND_DRAFT",
      effect: "write",
      item: {
        to: "sam.okafor@acme.example",
        subject: "Q4 numbers",
        text: "Hi Sam, revenue for Q4 came in at 4.2M, up 12% on Q3.",
      },
    },
    policy: {
      behaviour: "ask",
      source: "safety",
      reason: "Sending something to other people asks you first.",
    },
  }),
  // Posting: where and what, from the arguments.
  "posting to a channel": action({
    toolRef: "composio-slack/SLACK_SEND_MESSAGE",
    scope: "composio-slack",
    args: {
      channel: "#bot-parity-testing",
      markdown_text: "*EA51 — EPAM Systems, Dec 10*\nQuestions by topic.",
    },
    target: { serverId: "composio-slack", toolName: "SLACK_SEND_MESSAGE" },
  }),
  // Deleting: the file by its name, as the server describes its id.
  "deleting a file": action({
    toolRef: "composio-googledrive/GOOGLEDRIVE_DELETE_FILE",
    scope: "composio-googledrive",
    args: { fileId: "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789" },
    target: {
      serverId: "composio-googledrive",
      toolName: "GOOGLEDRIVE_DELETE_FILE",
      item: { name: "Q4 board deck (old).pdf" },
    },
  }),
  // Paying: an app's action that moves money.
  paying: action({
    toolRef: "composio-stripe/STRIPE_CREATE_PAYMENT_LINK",
    scope: "composio-stripe",
    args: {
      price: "price_1QxYz",
      quantity: 3,
      customer_email: "billing@acme.example",
    },
    target: {
      serverId: "composio-stripe",
      toolName: "STRIPE_CREATE_PAYMENT_LINK",
    },
  }),
  // Sending a screenshot (app/tests/approval-answered-layout.test.tsx): the picture, never a line naming its id.
  "uploading a screenshot": action({
    toolRef: "composio-slack/SLACK_UPLOAD_OR_CREATE_A_FILE_IN_SLACK",
    scope: "composio-slack",
    args: {
      channels: "#design",
      initial_comment: "The new header.",
      file: SHOT,
    },
    target: {},
    pictures: [
      {
        id: SHOT,
        name: "screenshot.png",
        mimeType: "image/png",
        sizeBytes: 182_400,
        width: 1280,
        height: 800,
      },
    ],
  }),
  // A command on the Bot's computer.
  "running a command": action({
    toolRef: "computer_run_command",
    scope: "workspace",
    args: { command: "rm -rf build && bun run build", cwd: "/home/bot/site" },
  }),
  // Changing settings: before, after, and who it reaches.
  "changing the organization's settings": action({
    toolRef: "openbot-settings/update_organization_settings",
    scope: "openbot-settings",
    args: { settings: { proactiveDailyRuns: 22 } },
    target: {
      url: "builtin://openbot-settings",
      change: {
        after: { proactiveDailyRuns: 22 },
        before: { proactiveDailyRuns: 81 },
        changes: [
          {
            label: "Daily limit",
            before: "Up to 81 check-ins a day per Bot for each person",
            after: "Up to 22 check-ins a day per Bot for each person",
          },
        ],
        summary:
          "Daily limit: Up to 22 check-ins a day per Bot for each person",
        affected: {
          count: 14,
          people: [
            {
              name: "Priya Raman",
              email: "priya@northwind.test",
              effect: "changes",
            },
            {
              name: "Marcus Bell",
              email: "marcus@northwind.test",
              effect: "changes",
            },
          ],
          summary: "Everyone in OpenBot (14 people)",
        },
      },
    },
    policy: {
      behaviour: "ask",
      source: "safety",
      reason: "Changes to your organization ask you every time.",
      closed: true,
    },
  }),
  // Connecting: a change to the person's own connections, with no rows sent (the values that differ).
  "connecting an account": action({
    toolRef: "openbot-settings/manage_my_connections",
    scope: "openbot-settings",
    args: { action: "connect", app: "github" },
    target: {
      change: {
        summary: "Connect GitHub for your Bots",
        before: { github: false },
        after: { github: true },
      },
    },
  }),
  // Running a routine now: values, never a before.
  "running a routine now": action({
    toolRef: "routines/run_routine",
    scope: "routines",
    args: { routineId: "rt_7f3a" },
    target: {
      change: {
        summary: "Run “Morning pipeline” now, for real",
        changes: [
          {
            label: "What it does",
            before: null,
            after: "Sums the pipeline by stage",
          },
          { label: "Where it posts", before: null, after: "#sales-leads" },
        ],
      },
    },
  }),
};

/**
 * Every word the web's approval body draws for an action, from the web's own parts in the order its body picks them
 * (approval-body.tsx `ToolBody`, with the screenshots `WithApprovalPictures` draws first).
 */
function webShows(given: ApprovalAction): string[] {
  const words: string[] = (given.pictures ?? []).map((picture) => picture.id);
  const change = approvalChangeOf(given);
  if (change) {
    words.push(change.summary);
    const values = given.toolRef === "routines/run_routine";
    for (const row of changeRows(change))
      words.push(
        row.label,
        ...(values ? [] : [row.before ?? ""]),
        row.after ?? "",
      );
    const affected = change.affected;
    if (typeof affected === "string") words.push(affected);
    else if (affected)
      words.push(affected.summary, ...affected.people.map((one) => one.name));
    return words.filter(Boolean);
  }
  const share = shareOf(given);
  if (share && (share.text || share.files.length)) {
    for (const line of approvalDetails(approvalItemOf(given.target)))
      words.push(line.label, line.value);
    if (share.text) words.push(share.text);
    for (const file of share.files)
      words.push(
        file.name,
        `${kindLabel(file.mimeType, file.name)} · ${fileSize(file.sizeBytes)}`,
      );
    return words.filter(Boolean);
  }
  const command = commandOf(given);
  if (command) return [...words, command];
  if (isAppToolAction(given)) {
    const described = actionSummary(approvalItemOf(given.target));
    const called = actionSummary(given.args);
    const lines = withoutPictureNames(
      [
        ...described.where,
        ...described.title,
        ...described.rest,
        ...called.where,
        ...called.title,
        ...called.rest,
      ],
      given.pictures,
    ).filter(
      (line, index, all) =>
        all.findIndex((other) => other.label === line.label) === index,
    );
    for (const line of lines) words.push(line.label, line.value);
    const message = called.message ?? described.message;
    if (message) words.push(message);
  }
  return words.filter(Boolean);
}

/** Every word the phone's card carries for an action, wherever in the card it sits. */
function phoneShows(given: ApprovalAction): string[] {
  const words: string[] = [];
  const walk = (value: unknown) => {
    if (typeof value === "string") words.push(value);
    else if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === "object")
      Object.values(value).forEach(walk);
  };
  walk(approvalCard(given));
  return words;
}

test("a share's files are on the phone's card, as on the web's", () => {
  const share = KINDS["a share that sends a file"];
  if (!share) throw new Error("no share");
  const files = shareOf(share)?.files.map((file) => file.name);
  expect(files).toEqual(["group-budget.csv"]);
  expect(phoneShows(share)).toEqual(
    expect.arrayContaining(["group-budget.csv", "CSV · 96 bytes"]),
  );
});

test("every kind of approval shows on the phone everything the web shows", () => {
  const missing: Record<string, string[]> = {};
  for (const [kind, given] of Object.entries(KINDS)) {
    const web = webShows(given);
    // Each kind shows something: a walk over bodies the web leaves empty proves nothing.
    expect(web.length).toBeGreaterThan(0);
    const phone = phoneShows(given);
    const left = web.filter((word) => !phone.includes(word));
    if (left.length) missing[kind] = left;
  }
  expect(missing).toEqual({});
});
