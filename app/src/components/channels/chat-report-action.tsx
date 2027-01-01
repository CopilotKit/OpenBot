import { QueryClientContext } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { type ReactNode, useContext } from "react";
import { IconBug, IconDots } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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
    };

/**
 * The report identifies the turn without copying the person's message or the Bot's answer. Not
 * offered where whoever runs this OpenBot switched bug reporting off; the response's options menu
 * holds nothing else, so it goes too. Drawn where no query client is provided (an answer shown on
 * its own), it is offered, as it is before the server has said.
 */
export function ChatReportAction(report: ChatReport) {
  const router = useRouter({ warn: false });
  const client = useContext(QueryClientContext);
  if (!router) return null;
  const path = router.state.location.pathname;
  return client ? (
    <OfferedReportAction path={path} report={report} />
  ) : (
    <ReportAction path={path} report={report} />
  );
}

function OfferedReportAction(props: { path: string; report: ChatReport }) {
  return useOffersBugReports() ? <ReportAction {...props} /> : null;
}

function ReportAction({ path, report }: { path: string; report: ChatReport }) {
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
        <DropdownMenuItem render={link}>
          <IconBug />
          Report a problem with this response
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
