/**
 * WHAT AN APP'S ANSWER IS, READ ONCE FOR EVERY APP THAT DRAWS IT: calendar events, emails, messages,
 * files, pages, tasks or contacts, and each one's fields a card shows.
 *
 * SEEN IN REAL USE: asked "is Saturday free?", General Assistant read Google Calendar
 * on Claude and on GPT, answered correctly, and the answer was text alone. The events it read were a
 * folded step's raw JSON, and no card showed them. Nothing in the app drew an app's answer: a Bot had
 * to choose to draw one itself, with a component from its tools, and neither model did.
 *
 * WHAT THE LEADERS DO (read 1 Jan 2027). A connector's card is drawn by the host from the tool's
 * result, keyed on the tool, never left to the model: MCP Apps (SEP-1865, final 26 Jan 2026, used by
 * Claude and ChatGPT) has "host renders tool results using the specified UI resource"
 * (modelcontextprotocol.io/seps/1865-mcp-apps-interactive-user-interfaces-for-mcp), and ChatGPT's
 * apps draw the widget above a short reply that is not "redundant with the card"
 * (developers.openai.com/apps-sdk/concepts/ui-guidelines). Google's and Slack's connectors declare
 * no card of their own, so OpenBot is the host that knows what their answers are.
 *
 * SO THE KIND IS READ FROM THE ANSWER'S SHAPE, NOT FROM THE APP OR THE TOOL'S NAME. An app reached
 * through Composio, Arcade or its own MCP server answers with the vendor's records (Google Calendar's
 * `start.dateTime`, Slack's `ts`, Drive's `mimeType`, Linear's `identifier`), under whatever wrapper
 * the transport puts round them. Reading the records' fields covers every app that answers in its
 * vendor's shape, and a Bot connected over AG-UI calling the same tools is drawn the same, since the
 * card keys on the call and its result, never on which Bot made it.
 *
 * Shared: the web app draws the card from this (`app/src/components/connector-cards`), and the server
 * tells the Bot the card is shown from the same reading, so the two never disagree on what a card is.
 */

import { SHOWN_CARD_OPENING, withoutOpenBotNotes } from "./openbot-notes";
import { researchRoleOfTool } from "./research";

/** The kinds of answer an app's card is drawn for, each with a card in every app that draws them. */
export const CONNECTOR_RESULT_KINDS = [
  "events",
  "emails",
  "messages",
  "files",
  "pages",
  "tasks",
  "contacts",
] as const;

export type ConnectorResultKind = (typeof CONNECTOR_RESULT_KINDS)[number];

/**
 * How an app declares that it draws a kind's card (`openbotCards.tools`, `shared/drawn-cards.ts`):
 * `result/events`. The server then tells the Bot the card is shown, so its words don't list again
 * what the card shows; an app that declares none (Slack, a phone, a stock AG-UI client) is told
 * nothing and gets the whole answer in words.
 */
export const RESULT_CARD_REF_PREFIX = "result/";

export function resultCardRef(kind: ConnectorResultKind): string {
  return `${RESULT_CARD_REF_PREFIX}${kind}`;
}

export type EventItem = {
  title: string;
  /** As the app gave it: an ISO time, or a date alone for a whole day. */
  start: string;
  end?: string;
  allDay: boolean;
  location?: string;
  /** The calendar it is on, where the answer says. */
  calendar?: string;
  link?: string;
  cancelled?: boolean;
};

export type EmailItem = {
  subject: string;
  from?: string;
  at?: string;
  snippet?: string;
  unread?: boolean;
  /** How many messages, for a thread. */
  messages?: number;
  link?: string;
};

export type MessageItem = {
  text: string;
  author?: string;
  at?: string;
  channel?: string;
  replies?: number;
  link?: string;
};

export type FileItem = {
  name: string;
  /** Its type as the app said it: a MIME type, or an extension read from its name. */
  type?: string;
  folder: boolean;
  modified?: string;
  owner?: string;
  link?: string;
};

export type PageItem = { title: string; edited?: string; link?: string };

export type TaskItem = {
  title: string;
  /** Its short id, such as ENG-142 or #42. */
  key?: string;
  status?: string;
  done: boolean;
  assignee?: string;
  due?: string;
  link?: string;
};

export type ContactItem = {
  name: string;
  email?: string;
  company?: string;
  role?: string;
  phone?: string;
  link?: string;
};

/**
 * An app's answer as a card reads it. `changed`: the call made or changed what it shows (a created
 * event, a sent message), as OpenBot's outcome line says, rather than reading it.
 */
export type ConnectorResult = { changed: boolean } & (
  | { kind: "events"; items: EventItem[] }
  | { kind: "emails"; items: EmailItem[] }
  | { kind: "messages"; items: MessageItem[] }
  | { kind: "files"; items: FileItem[] }
  | { kind: "pages"; items: PageItem[] }
  | { kind: "tasks"; items: TaskItem[] }
  | { kind: "contacts"; items: ContactItem[] }
);

/** The most records one card is read with: a page of any app's list is 20 (the server's lean page). */
export const MOST_CARD_ITEMS = 100;

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** A string with something in it, trimmed, or undefined. */
function str(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

/** The first of these that is a string with something in it. */
function first(...values: unknown[]): string | undefined {
  for (const value of values) {
    const found = str(value);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** A web address only: anything else an app answered is never made a link. */
function web(...values: unknown[]): string | undefined {
  for (const value of values) {
    const found = str(value);
    if (found && /^https?:\/\//i.test(found)) return found;
  }
  return undefined;
}

/** A moment as ISO text, from an ISO string, a date, or seconds or milliseconds since 1970. */
function moment(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value > 0)
    return new Date(value > 1e12 ? value : value * 1000).toISOString();
  const text = str(value);
  if (!text) return undefined;
  if (/^\d{9,13}(\.\d+)?$/.test(text)) return moment(Number(text));
  return Number.isNaN(Date.parse(text)) ? undefined : text;
}

/* ------------------------------------------------------------------------------------------------
 * The answer's JSON, out of the words OpenBot and the transport put round it.
 * ---------------------------------------------------------------------------------------------- */

/** The untrusted-content notice the server puts round every app's answer: the answer inside it. */
const ENVELOPE =
  /<untrusted_data source="[^"]*">\n([\s\S]*?)\n<\/untrusted_data>/;

/** OpenBot's outcome line above an app's answer ("Ran: …"), taken off whole. */
const OUTCOME_LINE = /^(?:Ran|Partly ran|Already done): [^\n]*\n/;

/** The outcome line of a read, which changed nothing. */
const READ_ONLY_LINE = /^Ran: read only\b/;

/** How a failed or refused call's answer opens: no card is drawn for either. */
const NOT_AN_ANSWER = /^(?:Error:|Refused\.|<tool_use_error>)/;

/** Where the JSON value at the start of `text` closes, one past it, or -1 when it never does. */
function valueEnd(text: string): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "{" || char === "[") depth++;
    else if (char === "}" || char === "]") {
      depth--;
      if (depth === 0) return index + 1;
    }
  }
  return -1;
}

/**
 * The JSON an app answered with, or undefined: a refusal, a failure, words, or a list cut short; and
 * whether OpenBot's outcome line says the call changed something in the app.
 */
export function answerJson(result: string): {
  json: unknown;
  changed: boolean;
} {
  let text = withoutOpenBotNotes(result);
  // A JSON-encoded string, as a history keeps a text answer: read what it holds.
  if (text.trimStart().startsWith('"')) {
    try {
      const inner: unknown = JSON.parse(text.trim());
      if (typeof inner === "string") text = inner;
    } catch {
      // Not one after all.
    }
  }
  text = text.trimStart();
  const changed = OUTCOME_LINE.test(text) && !READ_ONLY_LINE.test(text);
  const none = { json: undefined, changed };
  if (NOT_AN_ANSWER.test(text)) return none;
  const inside = ENVELOPE.exec(text)?.[1];
  text = (inside ?? text.replace(OUTCOME_LINE, "")).trim();
  if (text[0] !== "{" && text[0] !== "[") return none;
  const end = valueEnd(text);
  if (end < 0) return none;
  let json: unknown;
  try {
    json = JSON.parse(text.slice(0, end));
  } catch {
    return none;
  }
  const carried = mcpToolAnswer(json);
  if (carried === undefined) return { json, changed };
  return typeof carried === "string"
    ? { json: answerJson(carried).json, changed }
    : { json: carried, changed };
}

/**
 * AN MCP TOOL'S OWN RESULT, PASSED ON AS IT CAME. A Bot connected over AG-UI may hand on what its MCP
 * client got (`CallToolResult`: `structuredContent`, or `content` as a list of parts), where OpenBot's
 * own Bots pass the text. The answer is the structured content when there is one, as the MCP spec
 * (2025-06-18, "Structured Content") says a client should read it, or else its text parts.
 */
function mcpToolAnswer(json: unknown): unknown {
  // A list of parts, as AG-UI carries a tool's answer that isn't one plain text.
  const parts = Array.isArray(json)
    ? json
    : isRecord(json) && json.isError !== true
      ? json.content
      : undefined;
  if (isRecord(json) && isRecord(json.structuredContent))
    return json.isError === true ? undefined : json.structuredContent;
  if (
    !Array.isArray(parts) ||
    parts.length === 0 ||
    !parts.every((part) => isRecord(part) && typeof part.type === "string")
  )
    return undefined;
  const texts = parts.flatMap((part) =>
    isRecord(part) && part.type === "text" && typeof part.text === "string"
      ? [part.text]
      : [],
  );
  return texts.length === 1 ? texts[0] : undefined;
}

/* ------------------------------------------------------------------------------------------------
 * Each kind: whether a record is one, and the fields a card shows, in each vendor's shape.
 * ---------------------------------------------------------------------------------------------- */

type Reader<T> = { is: (record: Json) => boolean; read: (record: Json) => T };

/** Google Calendar (`start.dateTime` or `start.date`) and Outlook (`start.dateTime`, `isAllDay`). */
const EVENT: Reader<EventItem> = {
  is: (record) => {
    const start = record.start;
    if (isRecord(start)) return Boolean(str(start.dateTime) ?? str(start.date));
    return false;
  },
  read: (record) => {
    const start = record.start as Json;
    const end = isRecord(record.end) ? record.end : {};
    const allDay =
      record.isAllDay === true ||
      (str(start.dateTime) === undefined && str(start.date) !== undefined);
    const location = record.location;
    return {
      title: first(record.summary, record.subject, record.title) ?? "",
      start: (first(start.dateTime, start.date) as string) ?? "",
      ...optional("end", first(end.dateTime, end.date)),
      allDay,
      ...optional(
        "location",
        isRecord(location)
          ? first(location.displayName, location.address)
          : str(location),
      ),
      ...optional(
        "calendar",
        first(
          record.calendarSummary,
          record.calendar_summary,
          record.calendarName,
          record.calendar,
        ),
      ),
      ...optional("link", web(record.htmlLink, record.webLink, record.url)),
      ...(record.status === "cancelled" || record.isCancelled === true
        ? { cancelled: true }
        : {}),
    };
  },
};

/** Who an email is from: a plain address, or Outlook's and Gmail's objects. */
function sender(value: unknown): string | undefined {
  if (isRecord(value)) {
    const address = isRecord(value.emailAddress) ? value.emailAddress : value;
    return first(address.name, address.address, address.email);
  }
  const text = str(value);
  if (!text) return undefined;
  // "Ann Lee <ann@example.com>" reads as the name.
  const named = /^"?([^"<]+?)"?\s*<[^>]+>$/.exec(text)?.[1];
  return named?.trim() || text;
}

/** Gmail (raw, as listed, and Composio's flat message) and Outlook. */
const EMAIL: Reader<EmailItem> = {
  is: (record) => {
    const preview = isRecord(record.preview) ? record.preview : {};
    const subject = first(record.subject, preview.subject);
    if (subject === undefined) return false;
    if (isRecord(record.from) && isRecord(record.from.user)) return false;
    return (
      str(record.sender) !== undefined ||
      str(record.from) !== undefined ||
      (isRecord(record.from) && isRecord(record.from.emailAddress)) ||
      str(record.threadId) !== undefined ||
      str(record.messageId) !== undefined ||
      Array.isArray(record.labelIds)
    );
  },
  read: (record) => {
    const preview = isRecord(record.preview) ? record.preview : {};
    const labels = Array.isArray(record.labelIds) ? record.labelIds : [];
    return {
      subject: first(record.subject, preview.subject) ?? "",
      ...optional("from", sender(record.sender ?? record.from)),
      ...optional(
        "at",
        moment(
          record.messageTimestamp ??
            record.date ??
            record.receivedDateTime ??
            record.sentDateTime ??
            record.internalDate,
        ),
      ),
      ...optional(
        "snippet",
        first(record.snippet, preview.body, record.bodyPreview),
      ),
      ...(labels.includes("UNREAD") || record.isRead === false
        ? { unread: true }
        : {}),
      ...optional("link", web(record.webLink, record.link)),
    };
  },
};

/** A Gmail thread as listed: its messages, read as the thread's first. */
const THREAD: Reader<EmailItem> = {
  is: (record) =>
    Array.isArray(record.messages) &&
    record.messages.some((message) => isRecord(message) && EMAIL.is(message)),
  read: (record) => {
    const messages = (record.messages as unknown[]).filter(
      (message): message is Json => isRecord(message) && EMAIL.is(message),
    );
    const opening = EMAIL.read(messages[0] as Json);
    const latest = EMAIL.read(messages.at(-1) as Json);
    return {
      ...opening,
      ...optional("at", latest.at ?? opening.at),
      ...optional("snippet", str(record.snippet) ?? opening.snippet),
      ...(messages.some((message) => EMAIL.read(message).unread)
        ? { unread: true }
        : {}),
      ...(messages.length > 1 ? { messages: messages.length } : {}),
    };
  },
};

/** Slack (`ts`), Microsoft Teams (`body` and `from.user`), Google Chat and Discord. */
const MESSAGE: Reader<MessageItem> = {
  is: (record) => {
    if (str(record.text) !== undefined && record.ts !== undefined) return true;
    if (
      isRecord(record.body) &&
      isRecord(record.from) &&
      isRecord(record.from.user)
    )
      return true;
    if (
      str(record.text) !== undefined &&
      isRecord(record.sender) &&
      str(record.createTime) !== undefined
    )
      return true;
    return (
      str(record.content) !== undefined &&
      isRecord(record.author) &&
      str(record.timestamp) !== undefined
    );
  },
  read: (record) => {
    const body = isRecord(record.body) ? record.body : {};
    const from = isRecord(record.from) ? record.from : {};
    const user = isRecord(from.user) ? from.user : {};
    const author = isRecord(record.author) ? record.author : {};
    const chatSender = isRecord(record.sender) ? record.sender : {};
    const channel = record.channel;
    const text = first(record.text, record.content, body.content) ?? "";
    return {
      text: body.contentType === "html" ? withoutTags(text) : text,
      ...optional(
        "author",
        first(
          record.username,
          record.user_name,
          record.real_name,
          user.displayName,
          author.global_name,
          author.username,
          chatSender.displayName,
          record.user,
        ),
      ),
      ...optional(
        "at",
        moment(record.ts ?? record.createdDateTime ?? record.createTime) ??
          moment(record.timestamp),
      ),
      ...optional(
        "channel",
        isRecord(channel) ? first(channel.name) : first(record.channel_name),
      ),
      ...(typeof record.reply_count === "number" && record.reply_count > 0
        ? { replies: record.reply_count }
        : {}),
      ...optional("link", web(record.permalink, record.webUrl, record.url)),
    };
  },
};

function withoutTags(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .trim();
}

/** The status word of a task, whatever the app calls it. */
function statusOf(record: Json): string | undefined {
  const fields = isRecord(record.fields) ? record.fields : {};
  for (const value of [record.state, record.status, fields.status]) {
    if (isRecord(value)) {
      const name = first(value.name, value.status);
      if (name) return name;
    }
    const text = str(value);
    if (text) return text;
  }
  return undefined;
}

const DONE_WORDS =
  /^(done|completed?|closed|resolved|merged|finished|cancell?ed|canceled)$/i;

/**
 * Linear (`identifier`), GitHub issues (`number` and `state`), Jira (`key` and `fields.summary`),
 * Asana (`completed`), Todoist (`content` and `due` or `checked`), Google Tasks, ClickUp, and any
 * record with a title and a status.
 */
const TASK: Reader<TaskItem> = {
  is: (record) => {
    if (str(record.identifier) && str(record.title)) return true;
    if (typeof record.number === "number" && str(record.title) && record.state)
      return true;
    if (
      str(record.key) &&
      isRecord(record.fields) &&
      str(record.fields.summary)
    )
      return true;
    if (
      str(record.name) &&
      (typeof record.completed === "boolean" || record.resource_type === "task")
    )
      return true;
    if (
      str(record.content) &&
      record.ts === undefined &&
      (typeof record.checked === "boolean" ||
        typeof record.is_completed === "boolean" ||
        isRecord(record.due))
    )
      return true;
    if (record.kind === "tasks#task" && str(record.title)) return true;
    return (
      (str(record.title) !== undefined || str(record.name) !== undefined) &&
      statusOf(record) !== undefined &&
      (isRecord(record.state) ||
        isRecord(record.status) ||
        record.priority !== undefined ||
        record.due_date !== undefined ||
        record.dueDate !== undefined)
    );
  },
  read: (record) => {
    const fields = isRecord(record.fields) ? record.fields : {};
    const status = statusOf(record);
    const assignee = record.assignee ?? fields.assignee;
    const assignees = Array.isArray(record.assignees) ? record.assignees : [];
    const due = record.due;
    const done =
      record.completed === true ||
      record.checked === true ||
      record.is_completed === true ||
      (status !== undefined && DONE_WORDS.test(status));
    const number =
      typeof record.number === "number" ? `#${record.number}` : undefined;
    return {
      title:
        first(record.title, fields.summary, record.name, record.content) ?? "",
      ...optional("key", first(record.identifier, record.key) ?? number),
      ...optional("status", status),
      done,
      ...optional(
        "assignee",
        isRecord(assignee)
          ? first(
              assignee.name,
              assignee.displayName,
              assignee.login,
              assignee.username,
            )
          : (str(assignee) ??
              (isRecord(assignees[0])
                ? first(assignees[0].name, assignees[0].login)
                : undefined)),
      ),
      ...optional(
        "due",
        isRecord(due)
          ? first(due.datetime, due.date)
          : first(
              due,
              record.due_on,
              record.dueDate,
              record.due_date,
              fields.duedate,
            ),
      ),
      ...optional(
        "link",
        web(record.url, record.html_url, record.permalink_url, record.webLink),
      ),
    };
  },
};

/** A Notion title: the property whose type is `title`, or a database's own title. */
function notionTitle(record: Json): string | undefined {
  const plain = (value: unknown) =>
    Array.isArray(value)
      ? value
          .map((part) =>
            isRecord(part) ? (str(part.plain_text) ?? str(part.text)) : "",
          )
          .join("")
          .trim() || undefined
      : str(value);
  const properties = isRecord(record.properties) ? record.properties : {};
  for (const property of Object.values(properties))
    if (isRecord(property) && property.type === "title")
      return plain(property.title);
  return plain(record.title);
}

/** Notion (its API and its hosted server), Confluence, and Google Docs read whole. */
const PAGE: Reader<PageItem> = {
  is: (record) =>
    record.object === "page" ||
    record.object === "database" ||
    ((record.type === "page" || record.type === "blogpost") &&
      str(notionTitle(record)) !== undefined) ||
    (str(record.documentId) !== undefined && str(record.title) !== undefined),
  read: (record) => {
    const links = isRecord(record._links) ? record._links : {};
    const confluence =
      str(links.base) && str(links.webui)
        ? `${links.base}${links.webui}`
        : undefined;
    const doc = str(record.documentId)
      ? `https://docs.google.com/document/d/${encodeURIComponent(record.documentId as string)}/edit`
      : undefined;
    const version = isRecord(record.version) ? record.version : {};
    return {
      title: notionTitle(record) ?? "",
      ...optional(
        "edited",
        moment(
          record.last_edited_time ?? record.timestamp ?? version.createdAt,
        ),
      ),
      ...optional("link", web(record.url, record.public_url, confluence, doc)),
    };
  },
};

const FOLDER_TYPE = "application/vnd.google-apps.folder";

/** Google Drive (`mimeType`), OneDrive and SharePoint (`file` or `folder`), Dropbox, Box. */
const FILE: Reader<FileItem> = {
  is: (record) => {
    if (str(record.name) === undefined) return false;
    return (
      str(record.mimeType) !== undefined ||
      isRecord(record.file) ||
      isRecord(record.folder) ||
      record[".tag"] === "file" ||
      record[".tag"] === "folder" ||
      ((record.type === "file" || record.type === "folder") &&
        record.id !== undefined)
    );
  },
  read: (record) => {
    const file = isRecord(record.file) ? record.file : {};
    const owners = Array.isArray(record.owners) ? record.owners : [];
    const owner = isRecord(owners[0]) ? owners[0] : {};
    const modifier = isRecord(record.lastModifyingUser)
      ? record.lastModifyingUser
      : {};
    const createdBy = isRecord(record.createdBy) ? record.createdBy : {};
    const createdUser = isRecord(createdBy.user) ? createdBy.user : {};
    const name = str(record.name) ?? "";
    const folder =
      record.mimeType === FOLDER_TYPE ||
      isRecord(record.folder) ||
      record[".tag"] === "folder" ||
      record.type === "folder";
    const extension = /\.([a-z0-9]{1,8})$/i.exec(name)?.[1]?.toLowerCase();
    return {
      name,
      ...optional("type", first(record.mimeType, file.mimeType) ?? extension),
      folder,
      ...optional(
        "modified",
        moment(
          record.modifiedTime ??
            record.lastModifiedDateTime ??
            record.server_modified ??
            record.modified_at,
        ),
      ),
      ...optional(
        "owner",
        first(owner.displayName, modifier.displayName, createdUser.displayName),
      ),
      ...optional(
        "link",
        web(
          record.webViewLink,
          record.webUrl,
          record.alternateLink,
          record.url,
        ),
      ),
    };
  },
};

/** A contact's fields, from HubSpot's properties, flattened or not. */
function contactFields(record: Json): Json {
  return isRecord(record.properties)
    ? { ...record, ...record.properties }
    : record;
}

/** HubSpot, Google Contacts, Salesforce, Slack's people, and any record with a name and an email. */
const CONTACT: Reader<ContactItem> = {
  is: (record) => {
    const fields = contactFields(record);
    if (str(fields.subject) !== undefined) return false;
    if (Array.isArray(fields.names) && Array.isArray(fields.emailAddresses))
      return true;
    if (
      (str(fields.firstname) ?? str(fields.lastname)) !== undefined &&
      (str(fields.email) ?? str(fields.company) ?? str(fields.phone)) !==
        undefined
    )
      return true;
    const profile = isRecord(fields.profile) ? fields.profile : {};
    if (str(fields.real_name) && (str(profile.email) || str(profile.title)))
      return true;
    return (
      str(fields.email ?? fields.Email) !== undefined &&
      (str(fields.name ?? fields.Name) ??
        str(fields.displayName) ??
        str(fields.full_name)) !== undefined
    );
  },
  read: (record) => {
    const fields = contactFields(record);
    const profile = isRecord(fields.profile) ? fields.profile : {};
    const names = Array.isArray(fields.names) ? fields.names : [];
    const emails = Array.isArray(fields.emailAddresses)
      ? fields.emailAddresses
      : [];
    const organizations = Array.isArray(fields.organizations)
      ? fields.organizations
      : [];
    const phones = Array.isArray(fields.phoneNumbers)
      ? fields.phoneNumbers
      : [];
    const named = [str(fields.firstname), str(fields.lastname)]
      .filter(Boolean)
      .join(" ");
    const pick = (list: unknown[], key: string) =>
      isRecord(list[0]) ? str(list[0][key]) : undefined;
    const name =
      first(
        named,
        fields.name,
        fields.Name,
        fields.real_name,
        fields.displayName,
        fields.full_name,
        pick(names, "displayName"),
      ) ?? "";
    const organization = isRecord(organizations[0]) ? organizations[0] : {};
    return {
      name,
      ...optional(
        "email",
        first(fields.email, fields.Email, profile.email, pick(emails, "value")),
      ),
      ...optional(
        "company",
        first(fields.company, fields.Account, organization.name),
      ),
      ...optional(
        "role",
        first(fields.jobtitle, fields.Title, profile.title, organization.title),
      ),
      ...optional(
        "phone",
        first(fields.phone, fields.Phone, profile.phone, pick(phones, "value")),
      ),
      ...optional("link", web(fields.url, fields.hs_object_url)),
    };
  },
};

/**
 * The kinds in the order a record is tried against them: the most particular first, so an email is
 * never read as a contact for having a name and an address, nor an event as a task for its status.
 */
const READERS: readonly {
  kind: ConnectorResultKind;
  readers: readonly Reader<unknown>[];
}[] = [
  { kind: "events", readers: [EVENT] },
  { kind: "emails", readers: [EMAIL, THREAD] },
  { kind: "messages", readers: [MESSAGE] },
  { kind: "tasks", readers: [TASK] },
  { kind: "pages", readers: [PAGE] },
  { kind: "files", readers: [FILE] },
  { kind: "contacts", readers: [CONTACT] },
];

/** The first reader of the first kind a record is, or undefined. */
function readerOf(
  record: Json,
): { kind: ConnectorResultKind; reader: Reader<unknown> } | undefined {
  for (const { kind, readers } of READERS)
    for (const reader of readers)
      if (reader.is(record)) return { kind, reader };
  return undefined;
}

/** `[key]: value` where there is a value, so an item carries no empty fields. */
function optional<K extends string, V>(
  key: K,
  value: V | undefined,
): { [P in K]?: V } {
  return (value === undefined ? {} : { [key]: value }) as { [P in K]?: V };
}

/**
 * Every list of records in an answer, with how deep it sits, no deeper than a vendor nests one. A
 * list inside a record of another list (an event's attendees, a thread's messages) is read too, and
 * loses to the list it is inside (`connectorResultOf`).
 */
function listsIn(
  value: unknown,
  depth = 0,
  found: { records: Json[]; depth: number }[] = [],
): { records: Json[]; depth: number }[] {
  if (depth > 4) return found;
  if (Array.isArray(value)) {
    const records = value.filter(isRecord);
    if (records.length > 0 && records.length === value.length) {
      found.push({ records, depth });
      for (const record of records.slice(0, 3))
        for (const field of Object.values(record))
          listsIn(field, depth + 1, found);
    }
    return found;
  }
  if (!isRecord(value)) return found;
  for (const field of Object.values(value)) listsIn(field, depth + 1, found);
  return found;
}

/** The records an answer holds one of, nearest the top first: itself, then what it wraps. */
function singlesIn(value: unknown, depth = 0, found: Json[] = []): Json[] {
  if (depth > 3 || !isRecord(value)) return found;
  found.push(value);
  for (const field of Object.values(value)) singlesIn(field, depth + 1, found);
  return found;
}

/** A list's kind: the kind most of its first records are, where most are one. */
function kindOfList(records: readonly Json[]): ConnectorResultKind | undefined {
  const sample = records.slice(0, 10);
  const counts = new Map<ConnectorResultKind, number>();
  for (const record of sample) {
    const found = readerOf(record);
    if (found) counts.set(found.kind, (counts.get(found.kind) ?? 0) + 1);
  }
  let best: ConnectorResultKind | undefined;
  let most = 0;
  for (const [kind, count] of counts)
    if (count > most) {
      best = kind;
      most = count;
    }
  return best && most * 5 >= sample.length * 3 ? best : undefined;
}

/** The records of one kind, read, those of another kind in the list left out. */
function readAll(
  kind: ConnectorResultKind,
  records: readonly Json[],
  changed: boolean,
): ConnectorResult {
  const readers = READERS.find((entry) => entry.kind === kind)?.readers ?? [];
  const items: unknown[] = [];
  for (const record of records) {
    if (items.length >= MOST_CARD_ITEMS) break;
    const reader = readers.find((candidate) => candidate.is(record));
    if (reader) items.push(reader.read(record));
  }
  return { kind, items, changed } as ConnectorResult;
}

/**
 * Kinds a record is drawn for on its own. A single contact is left out: a lookup of who is signed in
 * ("get current user") answers with one, and is the Bot's own step, not something to show.
 */
const SINGLE_KINDS: ReadonlySet<ConnectorResultKind> = new Set([
  "events",
  "emails",
  "messages",
  "files",
  "pages",
  "tasks",
]);

/**
 * What an app answered, as a card reads it, or null when the answer is nothing a card is drawn for:
 * words, a refusal, a failure, an empty list, a list cut short mid-record, or records of no kind here.
 *
 * `result` is the result as the conversation keeps it: the server's untrusted-content notice round
 * it, OpenBot's outcome line above it and its notes after it are all read past.
 */
export function connectorResultOf(result: unknown): ConnectorResult | null {
  if (typeof result !== "string" || result.length === 0) return null;
  const { json, changed } = answerJson(result);
  if (json === undefined) return null;
  // A Composio answer that reached here whole says itself whether it worked.
  if (isRecord(json) && json.successful === false) return null;
  // The list nearest the top, and of two as near, the longer: a calendar's events, never the
  // attendees of one of them.
  let best:
    | { kind: ConnectorResultKind; records: Json[]; depth: number }
    | undefined;
  for (const { records, depth } of listsIn(json)) {
    const kind = kindOfList(records);
    if (!kind) continue;
    if (
      !best ||
      depth < best.depth ||
      (depth === best.depth && records.length > best.records.length)
    )
      best = { kind, records, depth };
  }
  if (best) {
    const read = readAll(best.kind, best.records, changed);
    return read.items.length > 0 ? read : null;
  }
  for (const record of singlesIn(json)) {
    const found = readerOf(record);
    if (found) {
      return SINGLE_KINDS.has(found.kind)
        ? readAll(found.kind, [record], changed)
        : null;
    }
  }
  return null;
}

/**
 * The servers OpenBot's own tools are named under. Their answers are OpenBot's, drawn by cards of
 * their own (settings, Routines) or none: never an app's card.
 */
const OPENBOT_SERVERS = new Set([
  "openbot-settings",
  "routines",
  "app-access",
  "check-ins",
  "bot",
  "plan",
  "openbot",
  "responsibility",
  "files",
  "images",
  "artifacts",
  "memory",
]);

/**
 * Whether a call on this server's tool is an app's, whose answer an app's card is drawn for: not one
 * of OpenBot's own tools, and not a web search or a page read (drawn as their sources, not as cards).
 */
export function isAppCall(server: string, tool: string): boolean {
  return (
    server !== "" &&
    !OPENBOT_SERVERS.has(server) &&
    researchRoleOfTool(server, tool) === null
  );
}

/**
 * The note the Bot is given on an app's answer its person's app draws as a card (the server writes
 * it, `SHOWN_CARD_OPENING` in openbot-notes.ts takes it off in every app): what the card shows, so
 * its words give the takeaway, as ChatGPT's apps guidelines ask ("Avoid content that is redundant
 * with the card").
 */
export function shownCardNote(result: ConnectorResult): string {
  return `${SHOWN_CARD_OPENING} ${connectorResultWords(result)}. Don't list, table or draw them again; give the takeaway in a sentence or two.`;
}

/** What a card of this kind shows, in words, for the Bot told it is shown. */
export function connectorResultWords(result: ConnectorResult): string {
  const count = result.items.length;
  const one = count === 1;
  switch (result.kind) {
    case "events":
      return `${count} calendar ${one ? "event" : "events"}`;
    case "emails":
      return `${count} ${one ? "email" : "emails"}`;
    case "messages":
      return `${count} ${one ? "message" : "messages"}`;
    case "files":
      return `${count} ${one ? "file" : "files"}`;
    case "pages":
      return `${count} ${one ? "page" : "pages"}`;
    case "tasks":
      return `${count} ${one ? "task" : "tasks"}`;
    case "contacts":
      return `${count} ${one ? "contact" : "contacts"}`;
  }
}
