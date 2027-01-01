import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { WorkIcon } from "@/components/icons";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { toast } from "@/components/ui/toast";
import { channelQueryOptions } from "@/lib/channels/queries";
import { failureToastType, loadFailureText } from "@/lib/load-failure";
import { offersTakeOver } from "@/lib/main-chat/driver";
import { useTakeOverWork } from "@/lib/main-chat/mutations";
import { requestForWork, useWorkDock } from "@/lib/requests/drawn-once";
import { stopTaskMutationOptions } from "@/lib/tasks/mutations";
import {
  jobKeepsItsBotDriving,
  jobUnderWay,
  taskQueryOptions,
} from "@/lib/tasks/queries";
import { queryClient } from "@/query-client";

/*
 * A WORK ITEM'S MENU, beside its link in the conversation that handed it out (the design's
 * `.manageTask`, "Manage {title}", and its menu, prototype `mainActions.menu`):
 *
 * - Review request: brings what the work waits on forward in the dock, where it is answered.
 * - Write a reply: opens the dock's reply to it, in the message box.
 * - Redirect, in its place on work that is running and asks nothing: turns the message box to the
 *   work, and what the person sends there it carries on with, without being stopped (redirectTask,
 *   lib/tasks/redirect.ts).
 * - Later: saves it for Later, as the dock's own Later does. Only in the dock's conversation, and only
 *   while it isn't saved already (Dismiss lives in For review, never here).
 * - Take over: takes the work's subthread over from its Bot and opens it, where the person drives.
 * - Open subthread: the way into the work's thread that today's card gave ("Go to thread").
 * - Stop, after a rule: stops the work, from any open stage, an approval waiting included. And the
 *   same Stop in sight beside the menu while the work is open.
 *
 * Each row calls what the server already serves, once: the dock's answer-by-id calls, takeOverConversation,
 * stopTask, redirectTask. A Bot does each of them through its own tools too (manage_tasks_list
 * put_off_request, stop and redirect, manage_conversation take_over), so nothing here is the
 * person's alone.
 *
 * Its look: work-item-menu.css for the button, and the menu is the one the conversation's own
 * options open (`.conversation-options`, conversation-head.css), both reached from styles.css.
 */

function said(error: Error) {
  toast.add({
    type: failureToastType(error),
    description: loadFailureText(error, error.message),
  });
}

export function WorkItemMenu({
  taskId,
  channelId,
  title,
}: {
  taskId: string;
  /** The work's own conversation (its subthread), when it has one. */
  channelId?: string | null;
  title: string;
}) {
  const [open, setOpen] = useState(false);
  // Pointed at or focused: about to open, so who drives its subthread is read before the rows draw.
  const [warm, setWarm] = useState(false);
  const navigate = useNavigate();
  const dock = useWorkDock();
  const task = useQuery(taskQueryOptions(taskId)).data;
  const request = dock ? requestForWork(dock.requests, taskId) : undefined;
  // Who drives the work's subthread: Take over is offered only where its Bot does.
  const thread = useQuery({
    ...channelQueryOptions(channelId ?? ""),
    enabled: (open || warm) && Boolean(channelId),
  }).data;
  const takeOver = useTakeOverWork();
  const stop = useMutation({
    ...stopTaskMutationOptions(queryClient),
    onError: said,
  });

  /*
   * Take over only while the work is still the Bot's to do (`jobKeepsItsBotDriving`): never once it
   * has ended, which nothing drives any more. The design offers a work item's menu only while the
   * work is open.
   */
  const canTakeOver =
    channelId && thread && jobKeepsItsBotDriving(task)
      ? offersTakeOver(channelId, thread, [])
      : false;
  /*
   * Stop from any open stage, an approval waiting included: stopping withdraws the approval as
   * stopped, and never runs it (the server's job stop). The one rule every Stop reads (`jobUnderWay`).
   */
  const canStop = jobUnderWay(task ?? undefined);
  /*
   * Redirect, where Write a reply would be (prototype `canDirect`): on work that is working and asks
   * nothing, where the server takes it, and never in a subthread the person drives, where they write
   * in it themselves.
   */
  const redirect = dock?.redirect;
  const canRedirect =
    redirect !== undefined &&
    task?.status === "working" &&
    !request &&
    thread?.driver !== "person";
  const name = `Manage ${title}`;

  return (
    <>
      {/*
       * ITS OWN STOP, IN SIGHT, where the job started: a running job is stopped from its row in the
       * conversation that handed it out, as Claude Code stops a background subagent from its own row
       * (code.claude.com/docs/en/sub-agents). Named for the job, so a screen reader hears which. The
       * conversation's own Stop ends only its own turn.
       */}
      {canStop ? (
        <button
          aria-label={`Stop ${title}`}
          className="work-item-manage"
          data-slot="work-item-stop"
          disabled={stop.isPending}
          onClick={() => stop.mutate(taskId)}
          title={`Stop ${title}`}
          type="button"
        >
          <WorkIcon.stop aria-hidden />
        </button>
      ) : null}
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger
          aria-label={name}
          className="work-item-manage"
          data-slot="work-item-manage"
          onFocus={() => setWarm(true)}
          onPointerEnter={() => setWarm(true)}
          title={name}
        >
          <WorkIcon.manage aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          aria-label={title}
          align="end"
          className="conversation-options work-item-menu"
          sideOffset={5}
        >
          {request && dock ? (
            <DropdownMenuItem
              data-action="review"
              onClick={() => dock.review(request.id)}
            >
              <WorkIcon.review aria-hidden />
              <span>Review request</span>
            </DropdownMenuItem>
          ) : null}
          {request && dock && request.canAnswer ? (
            <DropdownMenuItem
              data-action="reply"
              onClick={() => dock.startReply(request.id)}
            >
              <WorkIcon.reply aria-hidden />
              <span>Write a reply</span>
            </DropdownMenuItem>
          ) : null}
          {canRedirect ? (
            <DropdownMenuItem
              data-action="redirect"
              onClick={() => redirect({ taskId, title })}
            >
              <WorkIcon.redirect aria-hidden />
              <span>Redirect</span>
            </DropdownMenuItem>
          ) : null}
          {request && dock && request.later === null ? (
            <DropdownMenuItem
              data-action="later"
              onClick={() => dock.later(request.id)}
            >
              <WorkIcon.later aria-hidden />
              <span>Later</span>
            </DropdownMenuItem>
          ) : null}
          {canTakeOver && channelId ? (
            <DropdownMenuItem
              data-action="take-over"
              disabled={takeOver.pending}
              onClick={() => {
                takeOver.takeOver(channelId).catch(said);
              }}
            >
              <WorkIcon.takeOver aria-hidden />
              <span>Take over</span>
            </DropdownMenuItem>
          ) : null}
          {channelId ? (
            <DropdownMenuItem
              data-action="open"
              onClick={() => {
                void navigate({
                  to: "/channel/$channelId",
                  params: { channelId },
                });
              }}
            >
              <WorkIcon.open aria-hidden />
              <span>Open subthread</span>
            </DropdownMenuItem>
          ) : null}
          {canStop ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                data-action="stop"
                disabled={stop.isPending}
                onClick={() => stop.mutate(taskId)}
              >
                <WorkIcon.stop aria-hidden />
                <span>{stop.isPending ? "Stopping…" : "Stop"}</span>
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
