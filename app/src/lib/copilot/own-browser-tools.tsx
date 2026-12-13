import { useRenderTool } from "@copilotkit/react-core/v2";
import {
  ownToolAttempt,
  ownToolFailedLabel,
  ownToolLabel,
} from "@openbot/shared/tool-name";
import { useContext } from "react";
import { z } from "zod";
import { InlineApproval } from "@/components/approvals/inline-approval";
import { OwnBrowserPageCard } from "@/components/channels/own-browser-page-card";
import { ToolLine } from "@/components/channels/tool-line";
import { TurnInFlightContext } from "@/components/gallery/streaming";
import { IconBrowser } from "@/components/icons";
import {
  OWN_BROWSER_TOOLS,
  type OwnBrowserTool,
  readOwnBrowserAnswer,
} from "@/lib/own-browser/answer";

/**
 * How a Bot using the person's own signed-in browser reads in the conversation: a line while it
 * works, then the page's card (`OwnBrowserPageCard`), or a line saying why it didn't.
 *
 * RENDER ONLY. The four `openbot_own_browser_*` tools run on the server for every Bot, built-in or connected
 * over AG-UI, which asks the person first and has OpenBot Recorder do the step in their browser.
 * Nothing here registers a tool or decides anything. While OpenBot asks about a step, its approval
 * card is drawn in its place, and the card comes back once it is decided. Drawn from the stored
 * answer, so a reload draws the same card.
 *
 * DEPRECATED (David, 8 Dec 2026): OpenBot is doing nothing more with the browser Recorder extension,
 * and no Bot is offered these tools any more (the server's `OWN_BROWSER_TOOLS_OFFERED` is off).
 * Still mounted only so a conversation that already holds one of these calls draws it, not a raw
 * line. Never build on it.
 */
const parameters = z.object({
  url: z.string().optional(),
  tabId: z.number().optional(),
  ref: z.string().optional(),
  text: z.string().optional(),
  submit: z.boolean().optional(),
});

/** One call, as its line or its card. A component, so it can read whether its turn still runs. */
export function OwnBrowserCall({
  name,
  result,
}: {
  name: OwnBrowserTool;
  result?: unknown;
}) {
  const turnRunning = useContext(TurnInFlightContext);
  const answer = readOwnBrowserAnswer(result);
  const did = ownToolLabel(name) ?? "Used your browser";
  const icon = <IconBrowser aria-hidden className="size-3.5" />;
  if (answer?.kind === "page")
    return <OwnBrowserPageCard did={did} page={answer.page} />;
  if (answer?.kind === "refused")
    return (
      <ToolLine
        attempted={ownToolAttempt(name) ?? did}
        detail={answer.reason}
        icon={icon}
        label={did}
        refused
      />
    );
  if (answer?.kind === "other")
    return (
      <ToolLine
        detail={answer.text}
        failed
        failedLabel={ownToolFailedLabel(name) ?? undefined}
        icon={icon}
        label={did}
      />
    );
  return (
    <ToolLine
      attempted={ownToolAttempt(name) ?? did}
      icon={icon}
      // No answer, and the turn it belongs to is over: none is coming.
      interrupted={!turnRunning}
      label={turnRunning ? (ownToolLabel(name, true) ?? did) : did}
      running={turnRunning}
    />
  );
}

function OwnBrowserRenderer({ name }: { name: OwnBrowserTool }) {
  useRenderTool({
    name,
    parameters,
    render: ({ result, toolCallId }) => (
      <InlineApproval
        toolCallId={toolCallId}
        fallback={<OwnBrowserCall name={name} result={result} />}
      />
    ),
  });
  return null;
}

export function OwnBrowserTools() {
  return (
    <>
      {OWN_BROWSER_TOOLS.map((name) => (
        <OwnBrowserRenderer key={name} name={name} />
      ))}
    </>
  );
}
