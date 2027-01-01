import { type ReplyAnchors, replyModelLine } from "@openbot/shared/reply-model";
import { QueryClientContext, useQuery } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { type ReactNode, useContext } from "react";
import { IconBug, IconDots } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { replyModelQueryOptions } from "@/lib/channels/queries";
import { useOffersBugReports } from "@/lib/deployment/queries";

type ChatReport =
  | { kind: "stopped"; threadId?: string; reason: string; messageId?: string }
  | {
      kind: "response";
      threadId: string;
      messageId: string;
      /**
       * The menu's name: "Response options", or the new design's "More reply options", whose
       * menu holds the same report.
       */
      label?: string;
      /** The new design's look for the menu's button, beside the reply's other tools. */
      triggerClassName?: string;
      /** The menu's glyph, when the new design draws its own. */
      icon?: ReactNode;
      /**
       * The reply's model, said at the top of the menu (`ReplyModelLine`), where the reply is one of
       * a conversation's. Absent, the menu says nothing of it.
       */
      model?: ReplyModelAsk;
    };

/** Which reply of which conversation to say the model of, and how to find its run. */
export type ReplyModelAsk = {
  conversationId: string;
  /** The reply's last words' id. */
  replyId: string;
  /** What the reply is in the thread's messages (`replyAnchors`), worked out when the menu opens. */
  anchors: () => ReplyAnchors;
};

/**
 * The report identifies the turn without copying the person's message or the Bot's answer. Not
 * offered where whoever runs this OpenBot switched bug reporting off; a menu that then holds nothing
 * else goes too, and one that says the reply's model stays with that alone. Drawn where no query
 * client is provided (an answer shown on its own), it is offered, as it is before the server has
 * said, and the model is not asked for.
 */
export function ChatReportAction(report: ChatReport) {
  const router = useRouter({ warn: false });
  const client = useContext(QueryClientContext);
  if (!router) return null;
  const path = router.state.location.pathname;
  if (client) return <OfferedReportAction path={path} report={report} />;
  if (report.kind !== "response")
    return <ReportAction path={path} report={report} reports />;
  const { model: _unasked, ...alone } = report;
  return <ReportAction path={path} report={alone} reports />;
}

function OfferedReportAction(props: { path: string; report: ChatReport }) {
  const reports = useOffersBugReports();
  const saysModel = props.report.kind === "response" && !!props.report.model;
  return reports || saysModel ? (
    <ReportAction {...props} reports={reports} />
  ) : null;
}

/**
 * THE REPLY'S MODEL, at the top of its options: "Model: Claude Sonnet 4.5", quiet, as a label and not
 * something to press. Where the leaders put it: ChatGPT names a reply's model on its own controls,
 * and Claude keeps its per-reply controls under the reply. Asked for when the menu opens, never for
 * every reply drawn; the words wait until the answer is here, so a wrong model is never shown.
 */
function ReplyModelLine({ ask }: { ask: ReplyModelAsk }) {
  const { data, isPending, isError } = useQuery(
    replyModelQueryOptions(ask.conversationId, ask.replyId, ask.anchors),
  );
  const said = isPending
    ? null
    : isError
      ? "Couldn't load the model"
      : data
        ? replyModelLine(data.name)
        : "Model not known";
  return (
    <DropdownMenuGroup>
      <DropdownMenuLabel
        aria-busy={isPending || undefined}
        className="min-h-6 font-normal"
        data-slot="reply-model"
        {...(data ? { title: data.model } : {})}
      >
        {said}
      </DropdownMenuLabel>
    </DropdownMenuGroup>
  );
}

function ReportAction({
  path,
  report,
  reports,
}: {
  path: string;
  report: ChatReport;
  /** Whether this OpenBot takes bug reports: without, only the reply's model is in its menu. */
  reports: boolean;
}) {
  const stopped = report.kind === "stopped";
  const link = (
    <Link
      to="/report-a-bug"
      // A reply's report goes back to the reply; a stopped run's, to the end, where its notice is.
      search={stopped ? { from: path } : { from: path, at: report.messageId }}
      state={{
        reportError: {
          summary: stopped
            ? "The Bot stopped before it finished."
            : "There was a problem with this response.",
          details: [
            stopped ? report.reason : "Reported response",
            `Page: ${path}`,
            report.threadId && `Thread: ${report.threadId}`,
            report.messageId && `Message: ${report.messageId}`,
          ]
            .filter(Boolean)
            .join("\n"),
        },
      }}
    />
  );
  if (stopped) {
    return (
      <Button render={link} size="sm" variant="ghost">
        Report a bug
      </Button>
    );
  }
  const label = report.label ?? "Response options";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            aria-label={label}
            className={report.triggerClassName}
            title={label}
            size="icon-sm"
            variant="ghost"
          />
        }
      >
        {report.icon ?? <IconDots />}
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-max">
        {report.model ? <ReplyModelLine ask={report.model} /> : null}
        {report.model && reports ? <DropdownMenuSeparator /> : null}
        {reports ? (
          <DropdownMenuItem render={link}>
            <IconBug />
            Report a problem with this response
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
