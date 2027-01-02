/**
 * The artifact tools: what every Bot is offered to make, change, find, export and share artifacts.
 *
 * ONE SET FOR EVERY BOT. A Bot OpenBot runs and a Bot somebody connects over plain AG-UI are offered
 * exactly these tools, with these names, descriptions and arguments, and both are answered by the
 * server in the run, so a stock AG-UI agent that knows nothing about OpenBot makes the same artifacts
 * a built-in Bot makes, and the person sees the same cards. Nothing here is private to OpenBot's own
 * engines.
 *
 * The names and the argument schemas are the server's and the app's: the server answers them, and the
 * app draws a card for each one from its arguments and its answer (`readArtifactAnswer`). Change them
 * together.
 *
 * WRITES NAME THE VERSION THEY WERE MADE ON. Every tool that changes an artifact takes `if_version`,
 * the version the Bot last read, and the store refuses a write built on an older one. The Bot is told
 * the current version in the answer (`conflict`), reads it, and makes its change again on top. A
 * Bot's edit never silently overwrites a person's.
 *
 * EDITS ARE EXACT. `artifact_edit` replaces exact pieces of text, each of which must appear exactly
 * once, and applies all of them or none. A piece that matches nothing, or more than once, refuses the
 * whole edit and says which one and how many times it matched: Claude's own artifacts once reported
 * an edit that changed nothing as done.
 */
import { z } from "zod";
import { ARTIFACT_EXPORT_FORMATS } from "./export-formats";

export const ARTIFACT_CREATE_TOOL = "artifact_create";
export const ARTIFACT_EDIT_TOOL = "artifact_edit";
export const ARTIFACT_REWRITE_TOOL = "artifact_rewrite";
export const ARTIFACT_PATCH_TOOL = "artifact_patch";
export const ARTIFACT_RENAME_TOOL = "artifact_rename";
export const ARTIFACT_READ_TOOL = "artifact_read";
export const ARTIFACT_LIST_TOOL = "artifact_list";
export const ARTIFACT_VERSIONS_TOOL = "artifact_versions";
export const ARTIFACT_RESTORE_TOOL = "artifact_restore";
export const ARTIFACT_EXPORT_TOOL = "artifact_export";
export const ARTIFACT_SHARE_TOOL = "artifact_share";
/**
 * Pin an artifact for the person, or unpin it. Named in OpenBot's own namespace, as every tool added
 * since the rule is (shared/tests/own-tool-namespace.test.ts): a connected Bot's framework refuses a
 * tool whose name it already holds, and the artifact tools named before the rule keep theirs.
 */
export const ARTIFACT_PIN_TOOL = "openbot_artifact_pin";
/**
 * What the Artifacts screen and the artifact's own menu do to a whole artifact, beside editing and
 * sharing it: delete it, make a private copy, ask its owner for access, and, for whoever can share it,
 * read and turn down the requests for access. One tool with an `action` for each, in OpenBot's own
 * namespace. Saying yes to a request is `artifact_share`, as on the screen.
 */
export const ARTIFACT_MANAGE_TOOL = "openbot_artifact_manage";

/** Every artifact tool, in the order a Bot is offered them. */
export const ARTIFACT_TOOLS = [
  ARTIFACT_CREATE_TOOL,
  ARTIFACT_EDIT_TOOL,
  ARTIFACT_REWRITE_TOOL,
  ARTIFACT_PATCH_TOOL,
  ARTIFACT_RENAME_TOOL,
  ARTIFACT_READ_TOOL,
  ARTIFACT_LIST_TOOL,
  ARTIFACT_VERSIONS_TOOL,
  ARTIFACT_RESTORE_TOOL,
  ARTIFACT_EXPORT_TOOL,
  ARTIFACT_SHARE_TOOL,
  ARTIFACT_PIN_TOOL,
  ARTIFACT_MANAGE_TOOL,
] as const;

export type ArtifactToolName = (typeof ARTIFACT_TOOLS)[number];

const ARTIFACT_TOOL_NAMES: ReadonlySet<string> = new Set(ARTIFACT_TOOLS);

/** Whether a tool call is one of the artifact tools. */
export function isArtifactTool(name: string): name is ArtifactToolName {
  return ARTIFACT_TOOL_NAMES.has(name);
}

/**
 * The tools that write a new version, each of which names the version it was made on. A rename is
 * not one: it changes the artifact's record, not its content, and makes no version (the API's
 * `updateArtifact`), so it takes no `if_version`.
 */
export const ARTIFACT_WRITE_TOOLS: ReadonlySet<ArtifactToolName> = new Set([
  ARTIFACT_EDIT_TOOL,
  ARTIFACT_REWRITE_TOOL,
  ARTIFACT_PATCH_TOOL,
  ARTIFACT_RESTORE_TOOL,
]);

/** What an artifact is. The API's `ArtifactKind` (api/openapi/artifacts.yaml). */
export const ARTIFACT_KIND_NAMES = [
  "document",
  "slides",
  "dashboard",
  "sheet",
  "diagram",
  "page",
] as const;

export type ArtifactKindName = (typeof ARTIFACT_KIND_NAMES)[number];

/** Who can open an artifact besides the people it is shared with. The API's `ArtifactVisibility`. */
export const ARTIFACT_VISIBILITIES = [
  "private",
  "organization",
  "public",
] as const;

export type ArtifactVisibilityName = (typeof ARTIFACT_VISIBILITIES)[number];

/**
 * What an artifact can be exported as: the export API's own formats (export-formats.ts). Which ones
 * a kind takes is the export's to say.
 */
export {
  ARTIFACT_EXPORT_FORMATS,
  type ArtifactExportFormat,
} from "./export-formats";

/**
 * The shape of each kind's content, said to the model in the `content` argument's description.
 *
 * An open object in the schema rather than one union of every kind's schema, as the API's
 * `ArtifactContent` is: the server checks content against its kind before anything is saved and
 * answers with what was wrong, and one union of six kinds' schemas would go to the model on every
 * step of every run, a few thousand tokens for a tool most turns never call.
 */
const CONTENT_SHAPES = [
  "The artifact's content, as its kind's own JSON document:",
  'document: {"markdown": "..."}, Markdown with headings.',
  'slides: {"slides": [{"layout": "title" | "section" | "title-body" | "two-column" | "image" | "chart" | "table" | "quote" | "big-number" | "blank", "blocks": [...], "background"?: "default" | "muted" | "primary" | "inverse", "notes"?: "..."}], "theme"?: {...}}, where each block is {"type": "title" | "text" | "bullets" | "image" | "chart" | "table" | "quote" | "metric" | "callout" | "html" | "cards" | "diagram", ...}. Cards: {"type": "cards", "style"?: "grid" | "steps" | "compare", "items": [{"icon"?: "<name>", "title": "...", "text"?: "...", "tag"?: "...", "highlight"?: true}]}; a diagram: {"type": "diagram", "style": "rings" | "funnel", "items": [{"label": "...", "text"?: "..."}]}; bullets take "style"?: "list" | "chips".',
  'dashboard: {"datasets": {"<name>": {"columns": [{"key": "...", "label": "...", "type"?: "text" | "number" | "currency" | "percent" | "date" | "datetime" | "boolean" | "link"}], "rows": [[...], ...]}}, "widgets": [{"id": "...", "type": "metric" | "bar" | "line" | "area" | "pie" | "table" | "text" | "progress", "dataset": "<name>", "title"?: "...", "span"?: 1-12, ...}], "theme"?: {...}}. For bar, line, area and pie widgets, use one column key (a string) for "x" and a nonempty array of column keys for "y", even for one series. For example, {"x":"month","y":["sales"]}. Keep valid axes unchanged when correcting a chart. A metric uses "value". Progress uses "x", "value" and "target".',
  'sheet: {"sheets": [{"name": "...", "columns": [{"key": "...", "label": "...", "type"?: ...}], "rows": [[...], ...]}]}; a cell may be {"value": ..., "formula": "=..."}.',
  'An image is "asset:<sha256>" for a file stored with the artifact, an https:// address, or a small data:image/... address.',
  'diagram: {"format": "mermaid" | "svg", "source": "..."}.',
  'page: {"files": {"<path>": "<source>"}, "entry": "<path>", "packages"?: {"<npm name>": "<exact version>"}}, an HTML or React page compiled into one file.',
  'theme, where a kind takes one (slides, dashboard, document), is {"colors"?: {"primary"?, "accent"?, "background"?, "card"?, "muted"?, "foreground"?, "chart"?: [up to five]}, "dark"?: {the same keys, for dark mode}, "fontFamily"?: "...", "radius"?: number} over OpenBot\'s own design, every colour a hex such as "#1f6feb": colours chosen for the subject, as the artifacts guide says.',
].join(" ");

/**
 * The `content` argument. Named on its own so the one place the kinds' schemas could replace the open
 * object is here.
 */
export const artifactContentParameter = z
  .record(z.string(), z.unknown())
  .describe(CONTENT_SHAPES);

const artifactId = z
  .string()
  .min(1)
  .max(64)
  .describe("The artifact's id, as an earlier artifact answer gave it.");

const ifVersion = z
  .number()
  .int()
  .min(1)
  .describe(
    "The version you last read or wrote, from the answer that gave it to you. If the artifact has moved on since, nothing is changed and you are told the current version.",
  );

const note = z
  .string()
  .max(500)
  .optional()
  .describe("What changed in this version, in a few words.");

export const artifactCreateParameters = z.object({
  kind: z
    .enum(ARTIFACT_KIND_NAMES)
    .describe(
      "What it is. Prefer a typed kind: document for prose, slides for a deck, dashboard for figures and charts, sheet for rows and columns, diagram for a flow or a structure. Use page only for what the typed kinds can't hold or show.",
    ),
  title: z.string().min(1).max(200).describe("What it is called."),
  content: artifactContentParameter,
  /*
   * THE DRAWING IT IS MADE FROM, so the canvas showing that drawing opens this artifact rather than
   * offering to make another (the API's `ArtifactSource.surfaceId`). An argument every Bot is offered,
   * built-in or connected over AG-UI alike: the Bot drew the surface under an id of its own choosing,
   * so only the Bot can name it. An interface the Bot wrote (`generateSandboxedUi`) and a component it
   * showed (a gallery card or chart) have no surface id: each is named by the id of the call that drew
   * it, which the conversation keeps and the Bot holds in its own history, so the row under that
   * drawing finds it again after a reload (app drawn-answers.ts `drawingIdOf`).
   */
  drawing: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe(
      "Only when the person asks you to make one of your drawings an artifact: that drawing's surfaceId, the id you drew it under. For an interface you wrote (generateSandboxedUi) or a component you showed (a card or chart), which have no surfaceId, the id of the tool call that drew it. OpenBot remembers which drawing it came from, so the person opens this artifact from the drawing. Leave it out otherwise.",
    ),
});

export const artifactEditParameters = z.object({
  id: artifactId,
  if_version: ifVersion,
  edits: z
    .array(
      z.object({
        old: z
          .string()
          .min(1)
          .describe(
            "Text that appears exactly once in the artifact, character for character, with enough around it to be unique.",
          ),
        new: z.string().describe("What replaces it. Empty removes it."),
      }),
    )
    .min(1)
    .max(100)
    .describe(
      "Applied in order, all or none. The text is a document's Markdown, a diagram's source or a page's file; for slides, a dashboard or a sheet it is the content as JSON with two-space indents, as artifact_read gives it.",
    ),
  file: z
    .string()
    .min(1)
    .max(500)
    .optional()
    .describe(
      "Only for a page: which of its files to edit, the page's entry when absent. Leave it out for every other kind.",
    ),
  note,
});

export const artifactRewriteParameters = z.object({
  id: artifactId,
  if_version: ifVersion,
  content: artifactContentParameter,
  note,
});

export const artifactPatchParameters = z.object({
  id: artifactId,
  if_version: ifVersion,
  operations: z
    .array(
      z.object({
        op: z.enum(["add", "remove", "replace", "move", "copy", "test"]),
        path: z
          .string()
          .max(2000)
          .describe(
            "A JSON Pointer into the content, such as /slides/2/blocks/0/text or /datasets/sales/rows/-.",
          ),
        from: z
          .string()
          .max(2000)
          .optional()
          .describe("For move and copy, the JSON Pointer to take from."),
        value: z
          .unknown()
          .optional()
          .describe("For add, replace and test, the value."),
      }),
    )
    .min(1)
    .max(1000)
    .describe(
      "JSON Patch (RFC 6902) operations, applied in order, all or none.",
    ),
  note,
});

export const artifactRenameParameters = z.object({
  id: artifactId,
  title: z
    .string()
    .min(1)
    .max(200)
    .describe("Its new name, as the person will see it."),
});

/**
 * A pin is the person's own (the API's `updateArtifact` with `pinned`): it puts the artifact on their
 * Pinned list on Artifacts, changes nothing anybody else sees, and makes no version, so it takes no
 * `if_version`.
 */
export const artifactPinParameters = z.object({
  id: artifactId,
  pinned: z
    .boolean()
    .describe(
      "true pins it for the person; false unpins it. Either way only their own Pinned list changes.",
    ),
});

export const artifactReadParameters = z.object({
  id: artifactId,
  version: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe("An earlier version to read. The current one when absent."),
});

export const artifactListParameters = z.object({
  search: z
    .string()
    .max(200)
    .optional()
    .describe("Part of an artifact's title."),
  kind: z.enum(ARTIFACT_KIND_NAMES).optional(),
  bot: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe(
      "A Bot's name or id: only the artifacts made in the person's own conversations with that Bot, their pins first.",
    ),
  limit: z.number().int().min(1).max(50).optional(),
});

export const artifactVersionsParameters = z.object({ id: artifactId });

export const artifactRestoreParameters = z.object({
  id: artifactId,
  version: z
    .number()
    .int()
    .min(1)
    .describe("The earlier version to bring back."),
  if_version: ifVersion.describe(
    "The artifact's current version, as you last read it, so a restore never undoes a change you haven't seen.",
  ),
  note,
});

export const artifactExportParameters = z.object({
  id: artifactId,
  format: z
    .enum(ARTIFACT_EXPORT_FORMATS)
    .describe(
      "The file to make: pdf, docx or markdown for a document; pptx, pdf or png for slides; pdf or png for a dashboard; xlsx or csv for a sheet; svg, png or pdf for a diagram; html, pdf or png for a page.",
    ),
  version: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe("An earlier version to export. The current one when absent."),
});

const shareRole = z.enum(["viewer", "editor"]);

export const artifactShareParameters = z.object({
  id: artifactId,
  visibility: z
    .enum(ARTIFACT_VISIBILITIES)
    .optional()
    .describe(
      "Who can open it besides the people it is shared with: private (only them), organization (everybody in the organization), or public (anybody with its link). Unchanged when absent.",
    ),
  add: z
    .array(
      z.object({
        who: z
          .string()
          .min(1)
          .max(320)
          .describe(
            "A person's email address, or the name of a team or of a person in the organization. Someone outside the organization is sent an invitation by email.",
          ),
        role: shareRole.describe(
          "viewer can open it; editor can also change it.",
        ),
      }),
    )
    .max(50)
    .optional()
    .describe("People and teams to share it with."),
  remove: z
    .array(z.string().min(1).max(320))
    .max(50)
    .optional()
    .describe(
      "Email addresses, team names or people's names to take off it. Their access ends at once.",
    ),
});

/** What `openbot_artifact_manage` does, one action at a time. */
export const ARTIFACT_MANAGE_ACTIONS = [
  "delete",
  "duplicate",
  "request_access",
  "requests",
  "decline_request",
] as const;

export type ArtifactManageAction = (typeof ARTIFACT_MANAGE_ACTIONS)[number];

/**
 * The Artifacts screen's own operations, one per action: `deleteArtifact`, `duplicateArtifact`,
 * `requestArtifactAccess`, `getArtifactSharing` (its requests) and `dismissArtifactAccessRequest`.
 * Each argument says which action takes it; the server refuses one an action needs and was not sent.
 */
export const artifactManageParameters = z.object({
  action: z
    .enum(ARTIFACT_MANAGE_ACTIONS)
    .describe(
      "delete: delete the artifact, every version of it and its comments, for everyone it is shared with (only its owner can). duplicate: make a private copy for the person. request_access: ask the artifact's owner for access, when the person can't open it or can only view it. requests: list who asked for access (owners and editors only). decline_request: turn down one of those requests without telling the person who asked.",
    ),
  id: artifactId,
  title: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe(
      'duplicate only: the copy\'s name. "<its name> (copy)" when absent.',
    ),
  version: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe(
      "duplicate only: an earlier version to copy. The current one when absent.",
    ),
  role: shareRole
    .optional()
    .describe(
      "request_access only: viewer to open it, editor to change it too. viewer when absent.",
    ),
  message: z
    .string()
    .max(1000)
    .optional()
    .describe(
      "request_access only: a short note for the owner, in the person's words.",
    ),
  request_id: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe("decline_request only: the request's id, from action requests."),
});

/**
 * How OpenBot asks before a Bot changes who can open an artifact: the approval gate's tool ref, which
 * the server asks under and the approval card names (`approvalPhrase` in tool-name.ts).
 */
export const ARTIFACT_SHARE_TOOL_REF = "openbot/artifact_share";

/**
 * How OpenBot asks before a Bot deletes, copies, asks for access to or turns down a request for an
 * artifact: the approval gate's tool ref for `openbot_artifact_manage`.
 */
export const ARTIFACT_MANAGE_TOOL_REF = `openbot/${ARTIFACT_MANAGE_TOOL}`;

/** "view" or "edit", for a role a request asks for. */
function accessWord(role: unknown): string {
  return role === "editor" ? "edit" : "view";
}

/**
 * What the approval card asks for `openbot_artifact_manage`, from its arguments and the artifact and
 * the people its preview names (`target`): "delete “Q4 launch plan” and every version of it", "make a
 * private copy of “Q4 launch plan”", "ask Dana Reyes for edit access to “Q4 launch plan”", "turn down
 * Sam Lee's request for “Q4 launch plan”". The card's own sentence says what follows from it.
 */
export function artifactManageAsk(args: unknown, target: unknown): string {
  const given = (args && typeof args === "object" ? args : {}) as {
    action?: unknown;
    role?: unknown;
  };
  const aimed = (target && typeof target === "object" ? target : {}) as {
    artifact?: { title?: unknown };
    owner?: unknown;
    requester?: unknown;
  };
  const title =
    typeof aimed.artifact?.title === "string" && aimed.artifact.title.trim()
      ? `“${aimed.artifact.title.trim()}”`
      : "an artifact";
  const named = (value: unknown) =>
    typeof value === "string" && value.trim() ? value.trim() : null;
  switch (given.action) {
    case "delete":
      return `delete ${title} and every version of it`;
    case "duplicate":
      return `make a private copy of ${title}`;
    case "request_access":
      return `ask ${named(aimed.owner) ?? "its owner"} for ${accessWord(given.role)} access to ${title}`;
    case "decline_request": {
      const who = named(aimed.requester);
      return `turn down ${who ? `${who}'s` : "a"} request for ${title}`;
    }
    default:
      return `change ${title}`;
  }
}

/** "a", "a and b", "a, b and c". */
function listed(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/**
 * What the approval card asks, from the share's arguments and the artifact it names (`target.artifact`),
 * naming everybody the share would reach so the person approves exactly that:
 * "share “Q4 launch plan” with anyone who has the link", "make “Q4 launch plan” private",
 * "share “Q4 launch plan” with sam@example.com and kim@example.com as viewers and Design as an
 * editor", "share “Q4 launch plan” with your organization and take sam@example.com off it".
 */
export function artifactShareAsk(args: unknown, target: unknown): string {
  const given = (args && typeof args === "object" ? args : {}) as {
    visibility?: unknown;
    add?: unknown;
    remove?: unknown;
  };
  const artifact =
    target && typeof target === "object"
      ? (target as { artifact?: { title?: unknown } }).artifact
      : undefined;
  const title =
    typeof artifact?.title === "string" && artifact.title.trim()
      ? `“${artifact.title.trim()}”`
      : "an artifact";
  const added = Array.isArray(given.add)
    ? given.add.flatMap((entry) => {
        if (!entry || typeof entry !== "object") return [];
        const { who, role } = entry as { who?: unknown; role?: unknown };
        if (typeof who !== "string" || !who.trim()) return [];
        return [
          { who: who.trim(), role: role === "editor" ? "editor" : "viewer" },
        ];
      })
    : [];
  const removed = Array.isArray(given.remove)
    ? given.remove.flatMap((who) =>
        typeof who === "string" && who.trim() ? [who.trim()] : [],
      )
    : [];
  const visibility =
    typeof given.visibility === "string" ? given.visibility : undefined;

  const viewers = added
    .filter((one) => one.role === "viewer")
    .map((one) => one.who);
  const editors = added
    .filter((one) => one.role === "editor")
    .map((one) => one.who);
  // With a single role, nobody needs telling which: "share it with sam@example.com".
  const people =
    viewers.length > 0 && editors.length > 0
      ? listed([
          `${listed(viewers)} as ${viewers.length === 1 ? "a viewer" : "viewers"}`,
          `${listed(editors)} as ${editors.length === 1 ? "an editor" : "editors"}`,
        ])
      : editors.length > 0
        ? `${listed(editors)} as ${editors.length === 1 ? "an editor" : "editors"}`
        : listed(viewers);

  const clauses: string[] = [];
  if (visibility === "public")
    clauses.push(`share ${title} with anyone who has the link`);
  else if (visibility === "organization")
    clauses.push(`share ${title} with your organization`);
  else if (visibility === "private") clauses.push(`make ${title} private`);
  if (people)
    clauses.push(
      clauses.length > 0
        ? `share it with ${people}`
        : `share ${title} with ${people}`,
    );
  if (removed.length > 0)
    clauses.push(
      clauses.length > 0
        ? `take ${listed(removed)} off it`
        : `take ${listed(removed)} off ${title}`,
    );
  return clauses.length > 0 ? listed(clauses) : `change who can open ${title}`;
}

/** Every tool's description, written for the model. */
export const ARTIFACT_TOOL_DESCRIPTIONS: Record<ArtifactToolName, string> = {
  [ARTIFACT_CREATE_TOOL]:
    "Make an artifact: a document, deck, dashboard, sheet, diagram or page the person can open beside the conversation, keep, edit and share, with its own link and version history. Use it only when the person asks to keep, save or share something, asks for a document or a website, or asks you to write or make something significant and self-contained that they are likely to edit, reuse or come back to. Not for an answer to what they wanted found out or worked out, research and analysis included, however long: give that in the conversation, once, in text or drawn. Make one artifact per piece of work and change it afterwards rather than making another. It is private to the person you work for until it is shared. Answers with its id, its version (1) and its link.",
  [ARTIFACT_EDIT_TOOL]:
    "Change part of an artifact by replacing exact pieces of text. Best for small changes: a sentence, a figure, a heading, a few lines. Each old text must appear exactly once; if one matches nothing or more than once, nothing is changed and you are told which one and how many times it matched, so read the artifact again and send a piece that is unique. Answers with the new version and the link.",
  [ARTIFACT_REWRITE_TOOL]:
    "Replace an artifact's whole content with new content of the same kind, as a new version. Use it only when most of the artifact changes; for a small change use artifact_edit or artifact_patch. Answers with the new version and the link.",
  [ARTIFACT_PATCH_TOOL]:
    "Change values inside a deck, dashboard or sheet with JSON Patch, without sending the rest: retitle a slide, add a row, change a widget's chart type. Applies all or none; an operation that can't apply changes nothing and you are told which one. Answers with the new version and the link.",
  [ARTIFACT_RENAME_TOOL]:
    "Rename an artifact: change the name it is listed and shared under. Its content and versions stay as they are, and no new version is made, so it needs no version from you. Use it when the person asks for a new name, or when what the artifact is about has changed. Answers with the artifact under its new name and the name it had.",
  [ARTIFACT_READ_TOOL]:
    "Read an artifact's content and its current version, or an earlier version's content. Read before you change an artifact you did not just write, and again whenever you are told it has moved on.",
  [ARTIFACT_LIST_TOOL]:
    "Find the artifacts the person can open, most recently changed first, by part of a title, by kind, or by the Bot whose conversations they were made in (that Bot's, their pins first). Each names the conversation and message it was made in, and the drawing it was made from, where known. Use it when they refer to something made earlier that is not in this conversation.",
  [ARTIFACT_VERSIONS_TOOL]:
    "List an artifact's versions, newest first, with who made each one (the person, a Bot for them, or a connected Bot), what changed and when.",
  [ARTIFACT_RESTORE_TOOL]:
    "Bring back an earlier version of an artifact. It becomes a new version on top, and nothing is lost: restoring version 2 of an artifact at version 5 makes version 6, a copy of 2. Answers with the new version and the link.",
  [ARTIFACT_EXPORT_TOOL]:
    "Turn an artifact into a real file the person can download, such as a .pptx, .docx, .xlsx or .pdf, and put it in this conversation. Use it only when the person asks for a file; otherwise the artifact itself is the result. Answers with the file.",
  [ARTIFACT_SHARE_TOOL]:
    "Change who can open an artifact: make it visible to the organization or to anyone with its link, or back to private, and share it with people or teams as viewers or editors, or take them off. OpenBot asks the person before anything changes, so don't ask them first. Answers with who can open it now.",
  [ARTIFACT_PIN_TOOL]:
    "Pin an artifact for the person you work for, or unpin it with pinned false. A pin is theirs alone: the artifact goes on their Pinned list on the Artifacts page, nobody else sees it pinned, and its content, versions and who can open it stay as they are. Use it only when the person asks to pin or unpin something, never on your own. Answers with the artifact and whether it is pinned now.",
  [ARTIFACT_MANAGE_TOOL]:
    "Do to a whole artifact what the Artifacts page does, as the person you work for: delete it (its owner only; it goes for everyone it is shared with, with every version and comment), duplicate it as a private copy of theirs, ask its owner for access, list the requests for access to one they can share, or turn one down (the person who asked isn't told; to say yes, share it with them with artifact_share). Use it only when the person asks for that, never on your own. OpenBot asks the person before anything changes, and a delete asks every time, so don't ask them first. Answers with what was done.",
};

/** The parameters of every tool, by name. */
export const ARTIFACT_TOOL_PARAMETERS = {
  [ARTIFACT_CREATE_TOOL]: artifactCreateParameters,
  [ARTIFACT_EDIT_TOOL]: artifactEditParameters,
  [ARTIFACT_REWRITE_TOOL]: artifactRewriteParameters,
  [ARTIFACT_PATCH_TOOL]: artifactPatchParameters,
  [ARTIFACT_RENAME_TOOL]: artifactRenameParameters,
  [ARTIFACT_READ_TOOL]: artifactReadParameters,
  [ARTIFACT_LIST_TOOL]: artifactListParameters,
  [ARTIFACT_VERSIONS_TOOL]: artifactVersionsParameters,
  [ARTIFACT_RESTORE_TOOL]: artifactRestoreParameters,
  [ARTIFACT_EXPORT_TOOL]: artifactExportParameters,
  [ARTIFACT_SHARE_TOOL]: artifactShareParameters,
  [ARTIFACT_PIN_TOOL]: artifactPinParameters,
  [ARTIFACT_MANAGE_TOOL]: artifactManageParameters,
} as const satisfies Record<ArtifactToolName, z.ZodType>;

/* ------------------------------------------------------------------------------------------------
 * Answers. Every answer is one JSON object, `{ ok: true, ... }` or `{ ok: false, ... }`, which the
 * model reads and the app draws a card from. A refusal is an answer, never a thrown error, so the
 * Bot can act on it and the person sees what happened.
 * --------------------------------------------------------------------------------------------- */

/** Who made a version. The API's `ArtifactAuthorKind`. */
export type ArtifactAuthorKindName = "person" | "bot" | "connected-bot";

/** One artifact, as every answer names it. */
export type ArtifactRef = {
  id: string;
  title: string;
  kind: string;
  /** The version this answer is about: the one just written, read or exported. */
  version: number;
  /** The artifact's link, for the person and for the Bot to give them. */
  url: string;
  visibility: string;
};

export type ArtifactVersionEntry = {
  version: number;
  author: { kind: string; name: string | null; onBehalfOf?: string | null };
  note: string | null;
  createdAt: string;
  restoredFrom?: number | null;
  current: boolean;
};

export type ArtifactExportedFile = {
  attachmentId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  /** The stored form every message uses, `/api/attachments/<id>`. */
  url: string;
};

export type ArtifactShareEntry = {
  who: string;
  role: "viewer" | "editor";
  /** member: someone in the organization; team: a team; invited: an email invitation. */
  kind: "member" | "team" | "invited";
};

/**
 * Something a page's build warned about: saved and working, but probably a mistake the Bot should
 * fix (a key written twice in one object, a comparison that is always false). The API's
 * `ArtifactContentIssue` in `ArtifactWriteResult.warnings`: `message` says where and what, and
 * `file`, `line` and `column` say where again, for the card.
 */
export type ArtifactBuildWarning = {
  message: string;
  file?: string;
  line?: number;
  column?: number;
};

export type ArtifactAnswer =
  /**
   * create, edit, rewrite, patch, restore: the artifact and the version written, and, for a page,
   * what its build warned about.
   */
  | {
      ok: true;
      artifact: ArtifactRef;
      restoredFrom?: number;
      warnings?: ArtifactBuildWarning[];
      /** create: the drawing it was made from, where the Bot named one (`drawing`). */
      madeFrom?: ArtifactDrawing;
    }
  /** rename: the artifact under its new name, at the version it was already at, and the old name. */
  | { ok: true; artifact: ArtifactRef; renamed: { from: string } }
  /** pin: the artifact, at the version it was already at, and whether it is pinned for the person now. */
  | { ok: true; artifact: ArtifactRef; pinned: boolean }
  /** read: the artifact, the version read and its content. */
  | {
      ok: true;
      artifact: ArtifactRef;
      currentVersion: number;
      content: unknown;
    }
  /** list */
  | { ok: true; artifacts: ArtifactRef[] }
  /** versions */
  | { ok: true; artifact: ArtifactRef; versions: ArtifactVersionEntry[] }
  /** export: the artifact and the file made from it. */
  | { ok: true; artifact: ArtifactRef; file: ArtifactExportedFile }
  /** share: who can open it now. */
  | {
      ok: true;
      artifact: ArtifactRef;
      shared: { visibility: string; people: ArtifactShareEntry[] };
    }
  /** manage, delete: the artifact that is gone, by what it was. It has no link any more. */
  | { ok: true; deleted: ArtifactDeleted }
  /** manage, duplicate: the copy, and what it was copied from. */
  | { ok: true; artifact: ArtifactRef; duplicatedFrom: ArtifactCopiedFrom }
  /** manage, request_access: what was asked for. Says nothing about the artifact the person can't open. */
  | { ok: true; requested: ArtifactAccessAsked }
  /** manage, requests: who asked for access to it, oldest first. */
  | { ok: true; artifact: ArtifactRef; requests: ArtifactAccessRequestEntry[] }
  /** manage, decline_request: the request turned down. */
  | { ok: true; artifact: ArtifactRef; declined: ArtifactAccessRequestEntry }
  | ArtifactRefusal;

export type ArtifactDeleted = { id: string; title: string; kind: string };

/**
 * A drawing an artifact was made from: the conversation it is in and the surface's id there (the
 * API's `ArtifactSource` `conversationId` and `surfaceId`).
 */
export type ArtifactDrawing = { conversationId: string; surfaceId: string };

export type ArtifactCopiedFrom = { id: string; title: string; version: number };

/**
 * A request for access, as `openbot_artifact_manage` asked it: the artifact's name and owner only
 * where the person can already open it, since asking reveals nothing about one they can't.
 */
export type ArtifactAccessAsked = {
  id: string;
  role: "viewer" | "editor";
  title: string | null;
  owner: string | null;
};

/** One request for access to an artifact (the API's `ArtifactAccessRequest`). */
export type ArtifactAccessRequestEntry = {
  id: string;
  /** The person's name, or their email address when they have none. */
  who: string;
  email: string;
  role: "viewer" | "editor";
  message: string | null;
  createdAt: string;
};

export type ArtifactRefusal = {
  ok: false;
  /** What the Bot is told: what went wrong and what to do next. */
  reason: string;
  /** The write was built on an older version: this is the current one. */
  conflict?: { currentVersion: number };
  /** An edit that could not apply: which one, from 0, and how many times its old text matched. */
  failedEdit?: { index: number; matches: number };
  /** A JSON Patch operation that could not apply, from 0, or null when the result was not valid. */
  failedOperation?: { index: number | null };
  /** The person declined, or OpenBot's policy refused it. */
  refused?: true;
  /**
   * Refused because nobody asked for it in a conversation: a delete in a routine, a goal, a proactive
   * check or a hand-off, which only happens when the person asks for it themselves.
   */
  unattended?: true;
  /** The artifact, where the refusal is about one the Bot can open. */
  artifact?: ArtifactRef;
};

/**
 * An answer as an object, from whichever form it arrives in: the object, its JSON, or its JSON
 * written as a JSON string again. The built-in runtime hands a tool's text answer on as a JSON string
 * (`"{\"ok\":true,...}"`), and a connected Bot's run hands it on as it was, so the same answer
 * reaches the app both ways and must read the same.
 */
function parsedObject(
  text: unknown,
  depth = 0,
): Record<string, unknown> | null {
  if (typeof text === "object" && text !== null && !Array.isArray(text))
    return text as Record<string, unknown>;
  if (typeof text !== "string" || depth > 1) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "string"
      ? parsedObject(parsed, depth + 1)
      : typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
  } catch {
    return null;
  }
}

/** One artifact as an answer names it, or null when the value is not one. */
export function readArtifactRef(value: unknown): ArtifactRef | null {
  const ref = parsedObject(value);
  if (
    !ref ||
    typeof ref.id !== "string" ||
    !ref.id ||
    typeof ref.title !== "string" ||
    typeof ref.kind !== "string" ||
    typeof ref.version !== "number" ||
    !Number.isInteger(ref.version) ||
    ref.version < 1 ||
    typeof ref.url !== "string" ||
    typeof ref.visibility !== "string"
  )
    return null;
  return {
    id: ref.id,
    title: ref.title,
    kind: ref.kind,
    version: ref.version,
    url: ref.url,
    visibility: ref.visibility,
  };
}

/**
 * An artifact tool's answer, read back from what the server answered, or null for anything that is
 * not one (an error the run gave instead, a call still on its way).
 */
export function readArtifactAnswer(text: unknown): ArtifactAnswer | null {
  const answer = parsedObject(text);
  if (!answer || typeof answer.ok !== "boolean") return null;
  if (answer.ok === false) {
    if (typeof answer.reason !== "string") return null;
    const refusal: ArtifactRefusal = { ok: false, reason: answer.reason };
    const conflict = parsedObject(answer.conflict);
    if (conflict && typeof conflict.currentVersion === "number")
      refusal.conflict = { currentVersion: conflict.currentVersion };
    const failedEdit = parsedObject(answer.failedEdit);
    if (
      failedEdit &&
      typeof failedEdit.index === "number" &&
      typeof failedEdit.matches === "number"
    )
      refusal.failedEdit = {
        index: failedEdit.index,
        matches: failedEdit.matches,
      };
    const failedOperation = parsedObject(answer.failedOperation);
    if (
      failedOperation &&
      (typeof failedOperation.index === "number" ||
        failedOperation.index === null)
    )
      refusal.failedOperation = { index: failedOperation.index };
    if (answer.refused === true) refusal.refused = true;
    if (answer.unattended === true) refusal.unattended = true;
    const artifact = readArtifactRef(answer.artifact);
    if (artifact) refusal.artifact = artifact;
    return refusal;
  }
  if (Array.isArray(answer.artifacts)) {
    return {
      ok: true,
      artifacts: answer.artifacts
        .map(readArtifactRef)
        .filter((ref): ref is ArtifactRef => ref !== null),
    };
  }
  // A delete and a request for access name no artifact the person can open: read before the rest.
  const deleted = parsedObject(answer.deleted);
  if (deleted) {
    if (
      typeof deleted.id !== "string" ||
      typeof deleted.title !== "string" ||
      typeof deleted.kind !== "string"
    )
      return null;
    return {
      ok: true,
      deleted: { id: deleted.id, title: deleted.title, kind: deleted.kind },
    };
  }
  const requested = parsedObject(answer.requested);
  if (requested) {
    if (
      typeof requested.id !== "string" ||
      (requested.role !== "viewer" && requested.role !== "editor")
    )
      return null;
    return {
      ok: true,
      requested: {
        id: requested.id,
        role: requested.role,
        title: typeof requested.title === "string" ? requested.title : null,
        owner: typeof requested.owner === "string" ? requested.owner : null,
      },
    };
  }
  const artifact = readArtifactRef(answer.artifact);
  if (!artifact) return null;
  const copiedFrom = parsedObject(answer.duplicatedFrom);
  if (copiedFrom) {
    if (
      typeof copiedFrom.id !== "string" ||
      typeof copiedFrom.title !== "string" ||
      typeof copiedFrom.version !== "number"
    )
      return null;
    return {
      ok: true,
      artifact,
      duplicatedFrom: {
        id: copiedFrom.id,
        title: copiedFrom.title,
        version: copiedFrom.version,
      },
    };
  }
  if (Array.isArray(answer.requests))
    return {
      ok: true,
      artifact,
      requests: answer.requests.flatMap((entry) => {
        const request = readAccessRequest(entry);
        return request ? [request] : [];
      }),
    };
  if ("declined" in answer) {
    const declined = readAccessRequest(answer.declined);
    return declined ? { ok: true, artifact, declined } : null;
  }
  if (Array.isArray(answer.versions)) {
    return {
      ok: true,
      artifact,
      versions: answer.versions.flatMap((entry): ArtifactVersionEntry[] => {
        const version = parsedObject(entry);
        const author = parsedObject(version?.author);
        if (
          !version ||
          typeof version.version !== "number" ||
          typeof version.createdAt !== "string" ||
          !author ||
          typeof author.kind !== "string"
        )
          return [];
        return [
          {
            version: version.version,
            author: {
              kind: author.kind,
              name: typeof author.name === "string" ? author.name : null,
              ...(typeof author.onBehalfOf === "string"
                ? { onBehalfOf: author.onBehalfOf }
                : {}),
            },
            note: typeof version.note === "string" ? version.note : null,
            createdAt: version.createdAt,
            ...(typeof version.restoredFrom === "number"
              ? { restoredFrom: version.restoredFrom }
              : {}),
            current: version.current === true,
          },
        ];
      }),
    };
  }
  const file = parsedObject(answer.file);
  if (file) {
    if (
      typeof file.attachmentId !== "string" ||
      typeof file.name !== "string" ||
      typeof file.mimeType !== "string" ||
      typeof file.sizeBytes !== "number" ||
      typeof file.url !== "string"
    )
      return null;
    return {
      ok: true,
      artifact,
      file: {
        attachmentId: file.attachmentId,
        name: file.name,
        mimeType: file.mimeType,
        sizeBytes: file.sizeBytes,
        url: file.url,
      },
    };
  }
  const shared = parsedObject(answer.shared);
  if (shared) {
    if (typeof shared.visibility !== "string" || !Array.isArray(shared.people))
      return null;
    return {
      ok: true,
      artifact,
      shared: {
        visibility: shared.visibility,
        people: shared.people.flatMap((entry): ArtifactShareEntry[] => {
          const person = parsedObject(entry);
          if (
            !person ||
            typeof person.who !== "string" ||
            (person.role !== "viewer" && person.role !== "editor") ||
            (person.kind !== "member" &&
              person.kind !== "team" &&
              person.kind !== "invited")
          )
            return [];
          return [{ who: person.who, role: person.role, kind: person.kind }];
        }),
      },
    };
  }
  if ("content" in answer && typeof answer.currentVersion === "number")
    return {
      ok: true,
      artifact,
      currentVersion: answer.currentVersion,
      content: answer.content,
    };
  // A pin says only whether it is pinned now; read before the plain write it would otherwise look like.
  if (typeof answer.pinned === "boolean")
    return { ok: true, artifact, pinned: answer.pinned };
  const renamed = parsedObject(answer.renamed);
  if (renamed) {
    if (typeof renamed.from !== "string") return null;
    return { ok: true, artifact, renamed: { from: renamed.from } };
  }
  const warnings = readBuildWarnings(answer.warnings);
  const madeFrom = parsedObject(answer.madeFrom);
  return {
    ok: true,
    artifact,
    ...(typeof answer.restoredFrom === "number"
      ? { restoredFrom: answer.restoredFrom }
      : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
    ...(madeFrom &&
    typeof madeFrom.conversationId === "string" &&
    madeFrom.conversationId &&
    typeof madeFrom.surfaceId === "string" &&
    madeFrom.surfaceId
      ? {
          madeFrom: {
            conversationId: madeFrom.conversationId,
            surfaceId: madeFrom.surfaceId,
          },
        }
      : {}),
  };
}

/** One request for access as an answer names it, or null when the value is not one. */
function readAccessRequest(value: unknown): ArtifactAccessRequestEntry | null {
  const request = parsedObject(value);
  if (
    !request ||
    typeof request.id !== "string" ||
    typeof request.who !== "string" ||
    typeof request.email !== "string" ||
    (request.role !== "viewer" && request.role !== "editor") ||
    typeof request.createdAt !== "string"
  )
    return null;
  return {
    id: request.id,
    who: request.who,
    email: request.email,
    role: request.role,
    message: typeof request.message === "string" ? request.message : null,
    createdAt: request.createdAt,
  };
}

/** A write's build warnings, each one that has a message; anything else in the list is left out. */
export function readBuildWarnings(value: unknown): ArtifactBuildWarning[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry): ArtifactBuildWarning[] => {
    const warning = parsedObject(entry);
    if (!warning || typeof warning.message !== "string" || !warning.message)
      return [];
    const whole = (key: string) =>
      typeof warning[key] === "number" && Number.isInteger(warning[key])
        ? { [key]: warning[key] as number }
        : {};
    return [
      {
        message: warning.message,
        ...(typeof warning.file === "string" && warning.file
          ? { file: warning.file }
          : {}),
        ...whole("line"),
        ...whole("column"),
      },
    ];
  });
}
