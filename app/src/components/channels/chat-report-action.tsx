import { Link, useRouter } from "@tanstack/react-router";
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
  | { kind: "response"; threadId: string; messageId: string };

/**
 * The report identifies the turn without copying the person's message or the Bot's answer. Not
 * offered where whoever runs this OpenBot switched bug reporting off; the response's options menu
 * holds nothing else, so it goes too.
 */
export function ChatReportAction(report: ChatReport) {
  const router = useRouter({ warn: false });
  const offered = useOffersBugReports();
  if (!router || !offered) return null;
  const path = router.state.location.pathname;
  const stopped = report.kind === "stopped";
  const link = (
    <Link
      to="/report-a-bug"
      search={{ from: path }}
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
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            aria-label="Response options"
            title="Response options"
            size="icon-sm"
            variant="ghost"
          />
        }
      >
        <IconDots />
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
