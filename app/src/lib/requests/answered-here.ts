import { onOrganizationChange } from "@/lib/organizations/current";
import { keptByThePage } from "@/lib/page-memory";

/*
 * WHAT THIS TAB ANSWERED ITSELF.
 *
 * A request that leaves the open list was answered somewhere: here, where the person just pressed its
 * answer and its card folded into what they said, or somewhere else (a phone, another tab, Slack, a
 * rule, the server when its work stopped). Only the second kind needs its receipt shown where it
 * vanished: the person knows what they did here. So every answer sent from this tab notes what it
 * answered, by any of the names a request is known by: its own id, its record (`kind:id`), its tool
 * call or its interrupt.
 */

const answered = new Set<string>();
onOrganizationChange(() => answered.clear());
keptByThePage(() => answered.clear());

/** Note an answer sent from this tab, by each name it is known by. */
export function noteAnsweredHere(
  ...names: readonly (string | null | undefined)[]
): void {
  for (const name of names) if (name) answered.add(name);
}

/** Take the note back: the answer was refused, so whatever closed the request, it wasn't this tab. */
export function forgetAnsweredHere(
  ...names: readonly (string | null | undefined)[]
): void {
  for (const name of names) if (name) answered.delete(name);
}

/** The names a request is known by, as `noteAnsweredHere` takes them. */
export function requestNames(request: {
  id: string;
  source: { kind: string; id: string };
  toolCallId?: string | null;
  interruptId?: string | null;
}): string[] {
  return [
    request.id,
    `${request.source.kind}:${request.source.id}`,
    ...(request.toolCallId ? [`call:${request.toolCallId}`] : []),
    ...(request.interruptId ? [`interrupt:${request.interruptId}`] : []),
  ];
}

/** Whether this tab answered the request itself. */
export function answeredHere(request: Parameters<typeof requestNames>[0]) {
  return requestNames(request).some((name) => answered.has(name));
}
