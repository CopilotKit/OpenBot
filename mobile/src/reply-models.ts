import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { type ConversationMessage, ORGANIZATION_ID } from "./api";
import { listConversationReplyModels } from "./api/generated/conversations/conversations";
import { KINDS } from "./queries";
import {
  type ReplyRunModel,
  replyAnchors,
  replyModelLine,
  replyRunModel,
} from "./shared-copy/reply-model";

/*
 * WHICH MODEL WROTE EACH REPLY, in a Bot's chat on the phone: said at the top of the menu a long press on a finished
 * reply opens, as the web app says it in the reply's More reply options (listConversationReplyModels). One rule for
 * both apps finds a reply's run (../../shared/reply-model.ts, copied to ./shared-copy/reply-model.ts).
 *
 * The system's menu is drawn once it opens, so what it says is read before: the runs, a page at a time from the
 * newest, until every reply on screen is found or the list ends. Read again as a new reply arrives.
 */

/** At most this many pages of runs for one screen of replies: a thousand runs back. */
const MOST_PAGES = 10;

/**
 * What each Bot reply in `read` (the conversation's messages, newest first, as the API answers) says of its model:
 * "Model: Claude Sonnet 4.5", or "Model not known" where no run of it is known to say. Empty while off, or until the
 * runs are read.
 */
export function useReplyModels(
  channelId: string | undefined,
  read: readonly ConversationMessage[],
  on: boolean,
): ReadonlyMap<string, string> {
  const oldestFirst = useMemo(() => read.slice().reverse(), [read]);
  const replies = useMemo(
    () =>
      oldestFirst
        .filter((message) => message.role === "bot")
        .map((message) => message.id),
    [oldestFirst],
  );
  const newest = replies.at(-1);
  const anchored = useMemo(() => {
    const thread = oldestFirst.map((message) => ({
      id: message.id,
      person: message.role === "person",
      carried: Boolean(message.answeredBy),
    }));
    const ids = new Set(replies);
    return replies.map((id) => [id, replyAnchors(thread, ids, id)] as const);
  }, [oldestFirst, replies]);
  const runs = useQuery({
    queryKey: [...KINDS.conversations, channelId, "reply-models", newest],
    queryFn: async (): Promise<ReplyRunModel[]> => {
      const found: ReplyRunModel[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < MOST_PAGES; page += 1) {
        const answer = await listConversationReplyModels(
          ORGANIZATION_ID,
          channelId ?? "",
          { limit: 100, ...(cursor ? { cursor } : {}) },
        );
        found.push(...answer.replyModels);
        const unfound = anchored.some(
          ([, anchors]) => replyRunModel(anchors, found) === undefined,
        );
        if (!unfound || !answer.nextCursor) break;
        cursor = answer.nextCursor;
      }
      return found;
    },
    enabled: on && Boolean(channelId) && newest !== undefined,
    retry: false,
  });
  return useMemo(() => {
    const said = new Map<string, string>();
    if (!runs.data) return said;
    for (const [id, anchors] of anchored) {
      const run = replyRunModel(anchors, runs.data);
      said.set(id, run ? replyModelLine(run.name) : "Model not known");
    }
    return said;
  }, [anchored, runs.data]);
}
