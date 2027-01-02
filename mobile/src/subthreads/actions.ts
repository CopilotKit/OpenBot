/**
 * WHAT A SUBTHREAD'S MENU ROWS DO, for the row's menu, its long-press preview and the bar's menu alike
 * (./menu.ts draws the rows):
 *
 * - Rename and Move to… open a sheet of their own (app/rename-subthread.tsx, app/move-subthread.tsx), as the web app
 *   opens a dialog from the same menu.
 * - Delete and Leave group ask first, in the system's alert with Cancel and the action in the alert colour, as the web
 *   app's Delete dialog and the People sheet's Leave do: neither can be undone (Apple's HIG keeps an alert for what
 *   can't be undone, and Undo for what can: Archive keeps its Undo in the list).
 * - Schedule a routine opens New routine for the subthread's Bot, reporting in this subthread; Edit routine opens the
 *   routine that already reports here.
 */
import { router } from "expo-router";
import { AccessibilityInfo, Alert } from "react-native";
import type { Deployment } from "../api/generated/model";
import { queries } from "../queries";
import { queryClient } from "../query-client";
import {
  DELETE_BY_KIND,
  type DeleteKind,
  deleteByKindOutcome,
  LEAVE_SUBTHREAD,
  leaveSubthreadOutcome,
} from "../shared-copy/conversation-actions";
import { deleteSubthread, leaveSubthread } from "./writes";

/** The server's words for a refusal, else ours. */
const said = (failure: unknown, fallback: string) =>
  failure instanceof Error && failure.message ? failure.message : fallback;

/** The edition the phone holds, for what Delete says it does. */
function edition(): "team" | "personal" | undefined {
  const held = queryClient.getQueryData<Deployment>(
    queries.deployment().queryKey,
  )?.edition;
  return held === "personal" ? "personal" : held ? "team" : undefined;
}

export function openRename(id: string, title: string) {
  router.push({
    pathname: "/rename-subthread",
    params: { channelId: id, title },
  });
}

export function openMove(id: string, botId: string, busy: boolean) {
  router.push({
    pathname: "/move-subthread",
    params: { channelId: id, botId, ...(busy ? { busy: "1" } : {}) },
  });
}

/** New routine for the subthread's Bot, reporting here; or the routine that already does. */
export function openSchedule(
  id: string,
  botId: string,
  routineId: string | undefined,
) {
  router.push(
    routineId
      ? { pathname: "/routine-form", params: { routineId } }
      : {
          pathname: "/routine-form",
          params: { botId, conversationId: id },
        },
  );
}

/**
 * Delete, asked first. `before` runs once the person says Delete and before the write, where the subthread is the one
 * on screen: the screen leaves it rather than show a conversation that is gone. `failed` says a refusal. `kind` names
 * the question, as the web app's does (deleteKindOf).
 */
export function confirmDelete({
  id,
  title,
  kind,
  before,
  failed,
}: {
  id: string;
  title: string;
  kind: DeleteKind;
  before?: () => void;
  failed: (message: string) => void;
}) {
  Alert.alert(
    DELETE_BY_KIND[kind].title,
    deleteByKindOutcome(kind, title, edition()),
    [
      { text: "Cancel", style: "cancel" },
      {
        text: DELETE_BY_KIND.confirm,
        style: "destructive",
        onPress: () => {
          before?.();
          deleteSubthread(id)
            .then(() =>
              AccessibilityInfo.announceForAccessibility(`${title} deleted.`),
            )
            .catch((failure) =>
              failed(said(failure, DELETE_BY_KIND[kind].failed)),
            );
        },
      },
    ],
  );
}

/** Leave group, asked first, in the design's words. */
export function confirmLeave({
  id,
  title,
  me,
  before,
  failed,
}: {
  id: string;
  title: string;
  me: string;
  before?: () => void;
  failed: (message: string) => void;
}) {
  Alert.alert(LEAVE_SUBTHREAD.title, leaveSubthreadOutcome(title), [
    { text: "Cancel", style: "cancel" },
    {
      text: LEAVE_SUBTHREAD.confirm,
      style: "destructive",
      onPress: () => {
        before?.();
        leaveSubthread(id, me)
          .then(() =>
            AccessibilityInfo.announceForAccessibility(`You left ${title}.`),
          )
          .catch((failure) =>
            failed(said(failure, "You could not leave this conversation.")),
          );
      },
    },
  ]);
}
