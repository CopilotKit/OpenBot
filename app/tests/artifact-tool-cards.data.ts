import type { Message } from "@ag-ui/core";
import { DECLINED_BY_PERSON } from "@openbot/shared/approval-outcomes";
import {
  ARTIFACT_CREATE_TOOL,
  ARTIFACT_EDIT_TOOL,
  ARTIFACT_EXPORT_TOOL,
  ARTIFACT_LIST_TOOL,
  ARTIFACT_MANAGE_TOOL,
  ARTIFACT_PATCH_TOOL,
  ARTIFACT_PIN_TOOL,
  ARTIFACT_READ_TOOL,
  ARTIFACT_RENAME_TOOL,
  ARTIFACT_RESTORE_TOOL,
  ARTIFACT_REWRITE_TOOL,
  ARTIFACT_SHARE_TOOL,
  ARTIFACT_VERSIONS_TOOL,
  type ArtifactAccessRequestEntry,
  type ArtifactAnswer,
  type ArtifactRef,
} from "@openbot/shared/artifacts/tools";

/**
 * Artifact tool calls and the answers the server writes for them, shaped exactly as
 * shared/artifacts/tools.ts defines them (each one is read back through `readArtifactAnswer` by the
 * test, so a shape the contract doesn't take fails there first). Shared by the transcript test and
 * the browser fixture that photographs every card.
 */

export const ME = { name: "Dana Whitfield", email: "dana@example.com" };

const PLAN_ID = "4f9c2a7e1b3d4c5a8e6f0a1b2c3d4e5f";
const DECK_ID = "a1b2c3d4e5f60718293a4b5c6d7e8f90";

function ref(
  id: string,
  title: string,
  kind: string,
  version: number,
  visibility = "private",
): ArtifactRef {
  return {
    id,
    title,
    kind,
    version,
    url: `https://artifacts.open.bot/${id}`,
    visibility,
  };
}

export const PLAN = ref(PLAN_ID, "Q4 launch plan", "document", 3);
export const DECK = ref(DECK_ID, "Board update, November", "slides", 5);
export const CALCULATOR = ref(
  "c0ffee00c0ffee00c0ffee00c0ffee00",
  "Q4 pricing calculator",
  "page",
  7,
);

/** Two people asking for access to the plan, as the Share dialog lists them. */
const SAM_ASKS: ArtifactAccessRequestEntry = {
  id: "req_5d1a",
  who: "Sam Okafor",
  email: "sam@example.com",
  role: "editor",
  message: "I'm updating the pricing section for Thursday.",
  createdAt: "2026-12-10T15:04:00.000Z",
};
const LEE_ASKS: ArtifactAccessRequestEntry = {
  id: "req_9b20",
  who: "Lee Navarro",
  email: "lee@example.com",
  role: "viewer",
  message: null,
  createdAt: "2026-12-11T08:30:00.000Z",
};

export type Case = {
  /** What the test and the shots call it. */
  key: string;
  tool: string;
  args: Record<string, unknown>;
  /** What the server answered, or undefined for a call still on its way. */
  answer:
    | (ArtifactAnswer & { note?: string; excerpt?: string })
    | string
    | undefined;
};

export const CASES = {
  create: {
    key: "create",
    tool: ARTIFACT_CREATE_TOOL,
    args: {
      kind: "document",
      title: "Q4 launch plan",
      content: { markdown: "# Q4 launch plan\n\nShip the new onboarding." },
    },
    answer: {
      ok: true,
      artifact: { ...PLAN, version: 1 },
      excerpt: "# Q4 launch plan",
    },
  },
  edit: {
    key: "edit",
    tool: ARTIFACT_EDIT_TOOL,
    args: {
      id: PLAN.id,
      if_version: 2,
      edits: [{ old: "Ship the new onboarding.", new: "Ship onboarding v2." }],
      note: "Tightened the summary",
    },
    answer: { ok: true, artifact: PLAN, note: "Tightened the summary" },
  },
  rewrite: {
    key: "rewrite",
    tool: ARTIFACT_REWRITE_TOOL,
    args: {
      id: PLAN.id,
      if_version: 3,
      content: { markdown: "# Q4 launch plan\n\nRewritten." },
    },
    answer: {
      ok: true,
      artifact: { ...PLAN, version: 4 },
      note: "Rewrote it for the board",
    },
  },
  patch: {
    key: "patch",
    tool: ARTIFACT_PATCH_TOOL,
    args: {
      id: DECK.id,
      if_version: 4,
      operations: [
        { op: "replace", path: "/slides/0/blocks/0/text", value: "Q4" },
      ],
    },
    answer: { ok: true, artifact: DECK, note: "Retitled the first slide" },
  },
  rename: {
    key: "rename",
    tool: ARTIFACT_RENAME_TOOL,
    args: { id: PLAN.id, title: "Q4 launch plan, final" },
    answer: {
      ok: true,
      artifact: { ...PLAN, title: "Q4 launch plan, final" },
      renamed: { from: "Q4 launch plan" },
    },
  },
  renameRunning: {
    key: "rename-running",
    tool: ARTIFACT_RENAME_TOOL,
    args: { id: PLAN.id, title: "Q4 launch plan, final" },
    answer: undefined,
  },
  renameForbidden: {
    key: "rename-forbidden",
    tool: ARTIFACT_RENAME_TOOL,
    args: { id: PLAN.id, title: "Mine now" },
    answer: {
      ok: false,
      refused: true,
      reason:
        "The person you work for can open this artifact but not change it, so nothing was changed. Tell them, and offer to make a copy of your own with artifact_create.",
    },
  },
  renameNotFound: {
    key: "rename-not-found",
    tool: ARTIFACT_RENAME_TOOL,
    args: { id: "missing", title: "Q1 plan" },
    answer: {
      ok: false,
      reason:
        "There's no artifact missing that the person you work for can open. Nothing was changed. Use artifact_list to find the one they mean.",
    },
  },
  pin: {
    key: "pin",
    tool: ARTIFACT_PIN_TOOL,
    args: { id: PLAN.id, pinned: true },
    answer: { ok: true, artifact: PLAN, pinned: true },
  },
  unpin: {
    key: "unpin",
    tool: ARTIFACT_PIN_TOOL,
    args: { id: DECK.id, pinned: false },
    answer: { ok: true, artifact: DECK, pinned: false },
  },
  pinRunning: {
    key: "pin-running",
    tool: ARTIFACT_PIN_TOOL,
    args: { id: PLAN.id, pinned: true },
    answer: undefined,
  },
  pinForbidden: {
    key: "pin-forbidden",
    tool: ARTIFACT_PIN_TOOL,
    args: { id: PLAN.id, pinned: true },
    answer: {
      ok: false,
      refused: true,
      reason:
        "The person you work for can open this artifact by its link but isn't in its organization, so it can't be pinned for them. Nothing was changed.",
    },
  },
  pinNotFound: {
    key: "pin-not-found",
    tool: ARTIFACT_PIN_TOOL,
    args: { id: "missing", pinned: true },
    answer: {
      ok: false,
      reason:
        "There's no artifact missing that the person you work for can open. Nothing was changed. Use artifact_list to find the one they mean.",
    },
  },
  pageWarnings: {
    key: "page-warnings",
    tool: ARTIFACT_REWRITE_TOOL,
    args: {
      id: CALCULATOR.id,
      if_version: 6,
      content: { entry: "src/App.tsx", files: { "src/App.tsx": "..." } },
      note: "Added the annual toggle",
    },
    answer: {
      ok: true,
      artifact: CALCULATOR,
      note: "Added the annual toggle",
      warnings: [
        {
          file: "src/App.tsx",
          line: 14,
          column: 5,
          message:
            'src/App.tsx:14:5: Duplicate key "monthly" in object literal',
        },
        {
          file: "src/lib/price.ts",
          line: 3,
          column: 10,
          message:
            'src/lib/price.ts:3:10: The "typeof" operator will never evaluate to "undefinde"; did you mean "undefined"?',
        },
        {
          file: "src/App.tsx",
          line: 40,
          column: 1,
          message:
            'src/App.tsx:40:1: Comparison using the "===" operator here is always false',
        },
        {
          message: "The page names a package it never imports: date-fns",
        },
      ],
    },
  },
  restore: {
    key: "restore",
    tool: ARTIFACT_RESTORE_TOOL,
    args: { id: PLAN.id, version: 2, if_version: 5 },
    answer: { ok: true, artifact: { ...PLAN, version: 6 }, restoredFrom: 2 },
  },
  read: {
    key: "read",
    tool: ARTIFACT_READ_TOOL,
    args: { id: PLAN.id },
    answer: {
      ok: true,
      artifact: PLAN,
      currentVersion: 3,
      content: { markdown: "# Q4 launch plan\n\nShip onboarding v2." },
    },
  },
  list: {
    key: "list",
    tool: ARTIFACT_LIST_TOOL,
    args: { search: "q4" },
    answer: {
      ok: true,
      artifacts: [
        PLAN,
        DECK,
        ref("b1", "Q4 pipeline", "dashboard", 12, "organization"),
        ref("b2", "Q4 hiring tracker", "sheet", 2),
        ref("b3", "Q4 release flow", "diagram", 1),
        ref("b4", "Q4 pricing calculator", "page", 7, "public"),
        ref("b5", "Q4 retro notes", "document", 1),
      ],
    },
  },
  listEmpty: {
    key: "list-empty",
    tool: ARTIFACT_LIST_TOOL,
    args: { search: "budget" },
    answer: { ok: true, artifacts: [] },
  },
  versions: {
    key: "versions",
    tool: ARTIFACT_VERSIONS_TOOL,
    args: { id: PLAN.id },
    answer: {
      ok: true,
      artifact: { ...PLAN, version: 6 },
      versions: [
        {
          version: 6,
          author: { kind: "bot", name: "Researcher", onBehalfOf: ME.name },
          note: null,
          createdAt: "2026-11-30T09:58:00.000Z",
          restoredFrom: 2,
          current: true,
        },
        {
          version: 5,
          author: { kind: "connected-bot", name: "Scout" },
          note: "Added the risks section",
          createdAt: "2026-11-30T08:10:00.000Z",
          current: false,
        },
        {
          version: 4,
          author: { kind: "person", name: ME.name },
          note: "Fixed the dates",
          createdAt: "2026-11-29T16:20:00.000Z",
          current: false,
        },
        {
          version: 3,
          author: { kind: "bot", name: "Researcher", onBehalfOf: "Sam Ortiz" },
          note: "Tightened the summary",
          createdAt: "2026-11-28T11:00:00.000Z",
          current: false,
        },
        {
          version: 2,
          author: { kind: "person", name: "Sam Ortiz" },
          note: null,
          createdAt: "2026-11-27T10:00:00.000Z",
          current: false,
        },
        {
          version: 1,
          author: { kind: "bot", name: "Researcher", onBehalfOf: ME.name },
          note: "First draft",
          createdAt: "2026-11-26T10:00:00.000Z",
          current: false,
        },
      ],
    },
  },
  export: {
    key: "export",
    tool: ARTIFACT_EXPORT_TOOL,
    args: { id: DECK.id, format: "pptx" },
    answer: {
      ok: true,
      artifact: DECK,
      file: {
        attachmentId: "att-board-deck",
        name: "Board update, November.pptx",
        mimeType:
          "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        sizeBytes: 2_480_128,
        url: "/api/attachments/att-board-deck",
      },
    },
  },
  share: {
    key: "share",
    tool: ARTIFACT_SHARE_TOOL,
    args: {
      id: PLAN.id,
      visibility: "public",
      add: [{ who: "sam@example.com", role: "editor" }],
    },
    answer: {
      ok: true,
      artifact: { ...PLAN, visibility: "public" },
      shared: {
        visibility: "public",
        people: [
          { who: "Sam Ortiz", role: "editor", kind: "member" },
          { who: "Design", role: "viewer", kind: "team" },
          { who: "alex@partner.example", role: "viewer", kind: "invited" },
        ],
      },
    },
  },
  shareOrganization: {
    key: "share-organization",
    tool: ARTIFACT_SHARE_TOOL,
    args: { id: PLAN.id, visibility: "organization" },
    answer: {
      ok: true,
      artifact: { ...PLAN, visibility: "organization" },
      shared: { visibility: "organization", people: [] },
    },
  },
  conflict: {
    key: "conflict",
    tool: ARTIFACT_EDIT_TOOL,
    args: { id: PLAN.id, if_version: 2, edits: [{ old: "a", new: "b" }] },
    answer: {
      ok: false,
      reason:
        "The artifact has changed since version 2: it is at version 3. Read it again and make your change on top.",
      conflict: { currentVersion: 3 },
      artifact: PLAN,
    },
  },
  editNotFound: {
    key: "edit-not-found",
    tool: ARTIFACT_EDIT_TOOL,
    args: { id: PLAN.id, if_version: 3, edits: [{ old: "Ship Q3", new: "x" }] },
    answer: {
      ok: false,
      reason:
        "Edit 1's old text matched nothing. Nothing was changed. Read the artifact again and send a piece that appears exactly once.",
      failedEdit: { index: 0, matches: 0 },
      artifact: PLAN,
    },
  },
  editTwice: {
    key: "edit-twice",
    tool: ARTIFACT_EDIT_TOOL,
    args: { id: PLAN.id, if_version: 3, edits: [{ old: "Q4", new: "Q1" }] },
    answer: {
      ok: false,
      reason:
        "Edit 1's old text matched 2 times. Nothing was changed. Send a longer piece that appears exactly once.",
      failedEdit: { index: 0, matches: 2 },
      artifact: PLAN,
    },
  },
  patchFailed: {
    key: "patch-failed",
    tool: ARTIFACT_PATCH_TOOL,
    args: {
      id: DECK.id,
      if_version: 5,
      operations: [{ op: "remove", path: "/slides/40" }],
    },
    answer: {
      ok: false,
      reason:
        "Operation 1 could not apply: /slides/40 does not exist. Nothing was changed.",
      failedOperation: { index: 0 },
      artifact: DECK,
    },
  },
  shareDeclined: {
    key: "share-declined",
    tool: ARTIFACT_SHARE_TOOL,
    args: { id: PLAN.id, visibility: "public" },
    answer: {
      ok: false,
      reason: DECLINED_BY_PERSON,
      refused: true,
      artifact: PLAN,
    },
  },
  shareBlocked: {
    key: "share-blocked",
    tool: ARTIFACT_SHARE_TOOL,
    args: { id: PLAN.id, visibility: "public" },
    answer: {
      ok: false,
      reason:
        "Public links are turned off in this organization. Share it with people or the organization instead.",
      refused: true,
      artifact: PLAN,
    },
  },
  notFound: {
    key: "not-found",
    tool: ARTIFACT_READ_TOOL,
    args: { id: "missing" },
    answer: {
      ok: false,
      reason:
        "There is no artifact with that id that the person can open. Use artifact_list to find it.",
    },
  },
  running: {
    key: "running",
    tool: ARTIFACT_CREATE_TOOL,
    args: { kind: "slides", title: "Board update, November" },
    answer: undefined,
  },
  deleted: {
    key: "deleted",
    tool: ARTIFACT_MANAGE_TOOL,
    args: { action: "delete", id: DECK.id },
    answer: {
      ok: true,
      deleted: { id: DECK.id, title: DECK.title, kind: DECK.kind },
    },
  },
  deleteUnattended: {
    key: "delete-unattended",
    tool: ARTIFACT_MANAGE_TOOL,
    args: { action: "delete", id: DECK.id },
    answer: {
      ok: false,
      refused: true,
      unattended: true,
      reason:
        "Deleting an artifact can't be undone, so it only happens when you ask for it in a conversation. Nobody asked for it here, so it wasn't deleted.",
    },
  },
  deleteForbidden: {
    key: "delete-forbidden",
    tool: ARTIFACT_MANAGE_TOOL,
    args: { action: "delete", id: PLAN.id },
    answer: {
      ok: false,
      refused: true,
      reason: "Only the artifact's owner can delete it. Nothing was changed.",
    },
  },
  duplicate: {
    key: "duplicate",
    tool: ARTIFACT_MANAGE_TOOL,
    args: { action: "duplicate", id: PLAN.id },
    answer: {
      ok: true,
      artifact: ref(
        "d0c0ffee11223344556677889900aabb",
        "Q4 launch plan (copy)",
        "document",
        1,
      ),
      duplicatedFrom: { id: PLAN.id, title: PLAN.title, version: 3 },
    },
  },
  accessAsked: {
    key: "access-asked",
    tool: ARTIFACT_MANAGE_TOOL,
    args: { action: "request_access", id: DECK.id, role: "editor" },
    answer: {
      ok: true,
      requested: {
        id: DECK.id,
        role: "editor",
        title: DECK.title,
        owner: "Priya Raman",
      },
    },
  },
  requests: {
    key: "requests",
    tool: ARTIFACT_MANAGE_TOOL,
    args: { action: "requests", id: PLAN.id },
    answer: { ok: true, artifact: PLAN, requests: [SAM_ASKS, LEE_ASKS] },
  },
  requestDeclined: {
    key: "request-declined",
    tool: ARTIFACT_MANAGE_TOOL,
    args: { action: "decline_request", id: PLAN.id, request_id: SAM_ASKS.id },
    answer: { ok: true, artifact: PLAN, declined: SAM_ASKS },
  },
} satisfies Record<string, Case>;

export type CaseKey = keyof typeof CASES;

/** The tool message's content, as the runtime stores a server tool's answer. */
export function stored(answer: Case["answer"]): string | undefined {
  if (answer === undefined) return undefined;
  return typeof answer === "string" ? answer : JSON.stringify(answer);
}

/** A turn: the person's ask, then each call and its stored answer (none for a call still running). */
export function turn(
  cases: Case[],
  asked = "Make me a Q4 launch plan.",
  /** In front of every id, for a conversation of several turns. */
  prefix = "",
): Message[] {
  return [
    { id: `${prefix}u1`, role: "user", content: asked },
    ...cases.flatMap((call, index): Message[] => {
      const id = `${prefix}call-${call.key}-${index}`;
      const content = stored(call.answer);
      return [
        {
          id: `${prefix}a-${call.key}-${index}`,
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id,
              type: "function",
              function: {
                name: call.tool,
                arguments: JSON.stringify(call.args),
              },
            },
          ],
        },
        ...(content === undefined
          ? []
          : [
              {
                id: `${prefix}t-${call.key}-${index}`,
                role: "tool" as const,
                toolCallId: id,
                content,
              },
            ]),
      ];
    }),
  ];
}

/**
 * A version's content, as the artifacts API answers it, of the artifact's own kind: a deck's slides,
 * a document's Markdown. (A deck given Markdown has no slides to draw, and its glimpse falls back to
 * the content's JSON.)
 */
export function versionContent(id: string): Record<string, unknown> {
  if (id === DECK.id)
    return {
      slides: [
        {
          layout: "title",
          blocks: [
            {
              type: "title",
              text: "Board update, November",
              subtitle: "Revenue, hiring and the Q4 launches",
            },
          ],
        },
      ],
    };
  return { markdown: "# Q4 launch plan\n\nShip onboarding v2." };
}

/** What the artifacts API answers for the record and a version, for a card that reads them. */
export function artifactRecord(id: string) {
  const known =
    [PLAN, DECK, CALCULATOR].find((artifact) => artifact.id === id) ?? PLAN;
  return {
    id: known.id,
    title: known.title,
    kind: known.kind,
    visibility: known.visibility,
    owner: { id: "person-dana", name: ME.name },
    latestVersion: known.version,
    sharedVersion: null,
    conversationId: null,
    createdAt: "2026-11-26T10:00:00.000Z",
    updatedAt: "2026-11-30T09:58:00.000Z",
    updatedBy: { kind: "person", personId: "person-dana", name: ME.name },
    pinned: false,
    mine: true,
    canEdit: true,
    canShare: true,
    link: known.url,
  };
}
