/**
 * WHAT AN OPEN SUBTHREAD'S BAR MENU KNOWS OF IT AND DOES (./menu.ts draws its rows): who started it, whether it is
 * pinned, archived or a task's, from the lists the phone holds (its own read doesn't carry them); whether the server
 * changes a conversation's Bot and keeps the person's own order, from the deployment; and whether a routine already
 * reports here, from its Bot's routines.
 */
import { useState } from "react";
import { AccessibilityInfo, Alert } from "react-native";
import type { Conversation } from "../api/generated/model";
import { authClient } from "../auth";
import { queries } from "../queries";
import { redesignOffer } from "../redesign";
import { deleteKindOf } from "../shared-copy/conversation-actions";
import { shownTitle } from "../shared-copy/conversation-title";
import { pressSaid } from "../unsent";
import { useLoad } from "../use-load";
import {
  confirmDelete,
  confirmLeave,
  openMove,
  openRename,
  openSchedule,
} from "./actions";
import {
  endingFieldsOf,
  type SubthreadMenuId,
  type SubthreadMenuInput,
} from "./menu";
import { archiveSubthread, heldSummary, pinSubthread } from "./writes";

/** A refusal, said in the system's alert: the bar has no line of its own to say it on. */
const tell = (message: string) => Alert.alert(message);

const said = (failure: unknown, fallback: string) =>
  pressSaid(failure, fallback);

export function useSubthreadMenu({
  conversation,
  leadId,
  enabled,
  leave,
}: {
  conversation: Conversation | undefined;
  /** The subthread's own Bot. */
  leadId: string | undefined;
  /** An open conversation that isn't a main chat (a subthread or any other), in the new design. */
  enabled: boolean;
  /** Takes the person off the subthread, before it is deleted or left from under them. */
  leave: () => void;
}): {
  input?: SubthreadMenuInput;
  run: (id: SubthreadMenuId) => void;
} {
  const { data: session } = authClient.useSession();
  const signedIn = Boolean(session) && enabled;
  const deployment = useLoad(queries.deployment(), signedIn).data;
  const routines = useLoad(
    queries.botRoutines(leadId ?? ""),
    signedIn && Boolean(leadId),
  ).data;
  // Read again after the menu's own change, so the rows say what it is now.
  const [, redraw] = useState(0);
  if (!enabled || !conversation || !leadId) return { run: () => {} };
  const id = conversation.id;
  const held = heldSummary(id);
  const routine = routines?.find((one) => one.conversation.id === id);
  const botDrives = (held?.driver ?? conversation.driver) === "bot";
  const input: SubthreadMenuInput = {
    // Whose it is and who else is in it, as the one Delete and Leave rule reads them: the list's owner where it holds
    // one, else the conversation's own.
    ...endingFieldsOf({
      main: conversation.main,
      shared: conversation.shared,
      owner: held?.owner ?? held?.canRename ?? conversation.owner,
    }),
    pinned: held?.pinned,
    archived: held ? Boolean(held.archivedAt) : undefined,
    botChange: deployment?.conversationBotChange === true,
    botCount: conversation.botIds.length,
    task: held?.task,
    botDrives,
    routine: Boolean(routine),
    archive: redesignOffer(deployment).personalOrder,
    // Shared, or with several Bots: the group's rows, as the web app's group options draw them.
    group: conversation.shared === true || conversation.botIds.length > 1,
  };
  // What the row calls it (`listRow`), never its Bots' names: a Leave asked about losing the Bot.
  const title = shownTitle({ ...conversation, ...held, main: false }, "");
  const change = (work: Promise<unknown>, done: string, fallback: string) =>
    void work
      .then(() => {
        redraw((n) => n + 1);
        AccessibilityInfo.announceForAccessibility(done);
      })
      .catch((failure) => tell(said(failure, fallback)));

  const run = (row: SubthreadMenuId) => {
    if (row === "rename") openRename(id, held?.summary?.trim() ?? "");
    else if (row === "move")
      openMove(
        id,
        leadId,
        conversation.work !== undefined && conversation.work.length > 0,
      );
    else if (row === "schedule") openSchedule(id, leadId, routine?.id);
    else if (row === "pin")
      change(
        pinSubthread(id, !input.pinned),
        input.pinned ? `${title} unpinned` : `${title} pinned`,
        input.pinned
          ? "Couldn't unpin that subthread. Try again."
          : "Couldn't pin that subthread. Try again.",
      );
    else if (row === "archive")
      change(
        archiveSubthread(id, !input.archived),
        input.archived ? `${title} unarchived.` : `${title} archived.`,
        input.archived
          ? "Couldn't unarchive that subthread. Try again."
          : "Couldn't archive that subthread. Try again.",
      );
    else if (row === "remove")
      confirmDelete({
        id,
        title,
        kind: deleteKindOf({
          botCount: conversation.botIds.length,
          shared: conversation.shared,
        }),
        before: leave,
        failed: tell,
      });
    else if (row === "leave" && session?.user.id)
      confirmLeave({
        id,
        title,
        me: session.user.id,
        before: leave,
        failed: tell,
      });
  };
  return { input, run };
}
