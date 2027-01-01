import { ClientError } from "@/lib/client";
import { relativeTime } from "@/lib/relative-time";
import type { JoinRequest } from "./queries";
import { personName } from "./words";

/**
 * ASKING TO JOIN AN ORGANIZATION, AND ANSWERING: the words both sides read, and how a refusal is told.
 *
 * The person who asks reads nothing about the organization: not its name, not whether it exists (the
 * server answers them the same either way). Its owners and admins see who asked, what they wrote and
 * when, and answer on Organization settings, as Google Drive, Figma and ChatGPT's workspaces do.
 */

/** The access-lost page's line, in either design: what the link is, and the two ways in. */
export const ACCESS_LOST_LINE =
  "This link is to an organization you're not a member of. Ask to join it, or ask whoever sent it to invite you.";

/** The ask's heading, its line, and the message field, as Google Drive's "Request access" has them. */
export const ASK_TITLE = "Ask to join";
export const ASK_LINE =
  "Its admins see your name, your email address and your message.";
export const MESSAGE_LABEL = "Message (optional)";
export const MESSAGE_PLACEHOLDER = "Say why you need access";
/** The API's cap on the message, so the field stops where the server does. */
export const MESSAGE_MAX = 500;

/** After asking: the same whatever the server knows, so it never says the organization exists. */
export const SENT_TITLE = "Request sent";
export const SENT_LINE =
  "OpenBot will let you know when it's answered. You can ask again any time.";

/** The organization's own list of them, on Organization settings. */
export const REQUESTS_TITLE = "Requests";
export const REQUESTS_DESCRIPTION =
  "Approving adds them as a member. They hear either way.";

/** When somebody asked, and who: the row's second line. */
export function requestedLine(request: JoinRequest): string {
  const email = request.person.email.trim();
  const named = request.person.name?.trim();
  const when = `Asked ${relativeTime(request.requestedAt)}`;
  return named && email ? `${email} · ${when}` : when;
}

/** Who asked, as a row's title and the words after an answer. */
export function requesterName(request: JoinRequest): string {
  return personName(request.person);
}

/** What the page says once a request is answered, as the design says it. */
export function answeredSaid(
  request: JoinRequest,
  answer: "approved" | "declined",
): string {
  const who = requesterName(request);
  return answer === "approved"
    ? `Approved the request from ${who}. They're a member now.`
    : `Declined the request from ${who}.`;
}

/** The design's words for a request somebody else already answered. */
export const ALREADY_ANSWERED = "This request has already been reviewed.";

/**
 * Whether a refusal says the request no longer waits: already answered (409), or gone (404
 * JOIN_REQUEST_NOT_FOUND). Its row then goes, and the page says so in the design's words.
 */
export function requestNoLongerWaits(error: unknown): boolean {
  return (
    error instanceof ClientError &&
    (error.status === 409 ||
      (error.status === 404 && error.code === "JOIN_REQUEST_NOT_FOUND"))
  );
}

/** Where an admin answers them: the members page of Organization settings, at its Requests. */
export const JOIN_REQUESTS_PATH = "/settings/organization";
export const JOIN_REQUESTS_HASH = "join-requests";

/**
 * OpenBot's own notice of a new request, while it's open and out of sight: who asked, and what they
 * wrote. The tag is one per request, so a browser that also gets the server's push shows one.
 */
export function joinRequestNotice(request: JoinRequest) {
  const message = request.message?.trim();
  return {
    title: `${requesterName(request)} asked to join your organization`,
    body: message
      ? `“${message}”`
      : "Approve or decline it in Organization settings.",
    tag: `openbot-join-request-${request.id}`,
    path: `${JOIN_REQUESTS_PATH}#${JOIN_REQUESTS_HASH}`,
  };
}
