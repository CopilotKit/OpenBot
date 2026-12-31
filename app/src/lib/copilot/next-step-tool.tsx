import { WorkButton } from "@/components/licence/work-button";
import { useRenderTool } from "@copilotkit/react-core/v2";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { z } from "zod";
import { stashFirstMessage } from "@/components/channels/transcript-messages";
import {
  IconArrowUpRight,
  IconCheck,
  IconEyeOff,
  IconRadar,
} from "@/components/icons";
import { MetaLine } from "@/components/meta-line";
import { MetaTag } from "@/components/needs-you/board-row";
import { OriginBots } from "@/components/suggestions/origin-bots";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardFooter, CardTitle } from "@/components/ui/card";
import { checkInItemQueryOptions } from "@/lib/check-in-items/queries";
import { useConversation } from "@/lib/copilot/conversation";
import { useItemConversations } from "@/lib/deployment/queries";
import { openItemDialog } from "@/lib/item-dialog";
import { failureSaid } from "@/lib/load-failure";
import { stopIfNeedsCard } from "@/lib/plan/queries";
import { REFUSAL_MARKER } from "@/lib/plugins/tool-result";
import { resolveSuggestionMutationOptions, sourceSite } from "@/lib/proactive";
import { queryClient } from "@/query-client";

/**
 * Something a Bot raised for the person, drawn where it raised it: the card `suggest_next_step`
 * draws in a conversation the person is watching, such as a Chief of Staff's first look across their
 * Bots, which ends with "Here are N things I can take care of" and one of these for each.
 *
 * RENDER ONLY. The tool runs on the server and opens an item, the same item the Needs you board
 * lists, and answers with its id. Work on it and Hide here are the board's own (SuggestionRow): the
 * same routes, the same answer, the same place the work opens.
 *
 * WHAT IT SHOWS IS THE ITEM AS IT IS NOW, read by its id (`getCheckInItem`), not from the call. So a
 * conversation opened again, on this device or another, shows what became of each one: started,
 * hidden, or cleared by the Bot as no longer needed. The call's own words are drawn until the item has
 * been read, so the card is there as soon as the Bot raises it.
 *
 * Nothing in it is a Chief of Staff's own: any Bot's `suggest_next_step` in a conversation draws it.
 */
export const SUGGEST_NEXT_STEP_TOOL = "suggest_next_step";

const parameters = z.object({
  title: z.string().optional(),
  detail: z.string().optional(),
  sourceTool: z.string().optional(),
  sourceLink: z.string().optional(),
  fromBots: z.array(z.string()).optional(),
  fromItems: z.array(z.string()).optional(),
  /**
   * How soon it needs the person (OpenBot PR 3288): `now` pushes within a minute and is listed first,
   * `today` (or none) is never pushed and waits for the morning brief. A newer server may send a speed
   * this app doesn't know, which reads as today.
   */
  speed: z.string().optional(),
});

/** The server's answer, decoded however many times it was encoded: a JSON string of `{suggested}`. */
function decoded(result: unknown): unknown {
  let value = result;
  for (let depth = 0; depth < 3 && typeof value === "string"; depth++) {
    try {
      value = JSON.parse(value);
    } catch {
      return value;
    }
  }
  return value;
}

/** The id of the item the call opened, or undefined for a refusal or anything else. */
export function suggestedItemOf(result: unknown): string | undefined {
  const value = decoded(result);
  if (!value || typeof value !== "object") return undefined;
  const { suggested } = value as Record<string, unknown>;
  return typeof suggested === "string" && suggested ? suggested : undefined;
}

/** Whether the server refused the call ("Refused. …"): nothing was raised. */
export function refusedSuggestion(result: unknown): boolean {
  const value = decoded(result);
  return typeof value === "string" && value.startsWith(REFUSAL_MARKER);
}

/** What an item asks of the person, as the Chief of Staff's instructions have every detail start. */
export type NextStepKind = "Decision" | "Action" | "For information";

const KIND =
  /^\s*(?:\*\*)?(decision|action|for information)(?:\*\*)?\s*(?::|\.|-|–|—)(?:\*\*)?\s*/i;

/**
 * The kind an item's detail starts with, and the detail after it. A detail that starts with none of
 * the three has no kind, and is kept whole.
 */
export function kindOf(detail: string): {
  kind: NextStepKind | null;
  rest: string;
} {
  const match = KIND.exec(detail);
  if (!match?.[1]) return { kind: null, rest: detail };
  const word = match[1].toLowerCase();
  const kind: NextStepKind =
    word === "decision"
      ? "Decision"
      : word === "action"
        ? "Action"
        : "For information";
  return { kind, rest: detail.slice(match[0].length) };
}

/**
 * A Decision waits on the person's choice, so it carries `warning`, the scheme's color for what needs
 * them. An Action and a note For information carry none.
 */
const KIND_LOOK = {
  Decision: "warning",
  Action: "outline",
  "For information": "muted",
} as const;

export function NextStepTool() {
  useRenderTool({
    name: SUGGEST_NEXT_STEP_TOOL,
    parameters,
    render: ({ parameters: given, result, status, toolCallId }) => (
      <NextStepCard
        detail={given?.detail}
        now={given?.speed === "now"}
        result={result}
        running={status !== "complete" && result === undefined}
        sourceLink={given?.sourceLink}
        title={given?.title}
        toolCallId={toolCallId}
      />
    ),
  });
  return null;
}

/** What became of an item once it isn't open, said in place of its buttons. */
function Outcome({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <p
      className="flex items-center gap-2 text-muted-foreground text-sm [&_svg]:size-4 [&_svg]:shrink-0"
      role="status"
    >
      {icon}
      {children}
    </p>
  );
}

export function NextStepCard({
  title: calledTitle,
  detail: calledDetail,
  sourceLink: calledLink,
  now = false,
  result,
  running,
  toolCallId,
}: {
  title?: string;
  detail?: string;
  sourceLink?: string;
  /** Raised as Now: it needs the person soon, and was pushed to them at once. */
  now?: boolean;
  result: unknown;
  running: boolean;
  toolCallId: string;
}) {
  const id = running ? undefined : suggestedItemOf(result);
  const item = useQuery({
    ...checkInItemQueryOptions(id ?? ""),
    enabled: Boolean(id),
  });
  const navigate = useNavigate();
  const here = useParams({ strict: false }).channelId;
  const conversation = useConversation();
  const act = useMutation(
    resolveSuggestionMutationOptions(queryClient, {
      openConversation: ({ id: conversationId, message, started }) => {
        /*
         * Started there by the server: nothing is sent in the person's name. The conversation lists
         * the turn as its work, so one open on it (this one, for a Chief of Staff's own item) follows
         * the Bot picking it up. A server from before answers with a message to send instead.
         */
        if (started) {
          if (conversationId !== here)
            void navigate({
              to: "/channel/$channelId",
              params: { channelId: conversationId },
            });
          return;
        }
        // Already in it (a Chief of Staff's own item, in its own conversation): sent here.
        if (conversationId === here && conversation) {
          conversation.ask(message);
          return;
        }
        stashFirstMessage(conversationId, message);
        void navigate({
          to: "/channel/$channelId",
          params: { channelId: conversationId },
        });
      },
    }),
  );

  const itemPages = useItemConversations();
  // Refused, nothing was raised: the Bot's own words say what it does next.
  if (!running && refusedSuggestion(result)) return null;
  const known = item.data;
  const title = known?.title ?? calledTitle;
  if (!title?.trim()) return null;
  const { kind, rest } = kindOf(known?.detail ?? calledDetail ?? "");
  const link = known ? known.sourceLink : (calledLink ?? null);
  const site = link ? sourceSite(link) : null;
  const pressed = act.isPending ? act.variables.action : null;
  const status = known?.status;

  const footer = (() => {
    // Still being raised, or what became of it not known yet: nothing to press.
    if (!id || !known) return null;
    if (status === "open")
      return (
        <div className="flex flex-col gap-2">
          {act.error ? (
            <p className="text-destructive text-sm" role="alert">
              {failureSaid(act.error)}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            {itemPages ? (
              // Opened the one way it opens everywhere: its dialog, where a reply starts the work.
              <Button onClick={() => openItemDialog(known.id)} size="sm">
                Open
              </Button>
            ) : (
              <WorkButton
                disabled={act.isPending}
                onClick={() => {
                  // Bots can't run until a card is added: the dialog says why, in place of a run.
                  if (stopIfNeedsCard()) return;
                  act.mutate({ id: known.id, action: "start" });
                }}
                size="sm"
              >
                {pressed === "start" ? "Starting…" : "Work on it"}
              </WorkButton>
            )}
            <Button
              disabled={act.isPending}
              onClick={() => act.mutate({ id: known.id, action: "dismiss" })}
              size="sm"
              variant="ghost"
            >
              {pressed === "dismiss" ? "Hiding…" : "Hide"}
            </Button>
          </div>
        </div>
      );
    if (status === "started") {
      /*
       * Started in a conversation of its own (`conversationId`): Open goes back there, the one
       * conversation made for this item, never another item's. A server from before names none,
       * and the card says only that it started. Stacked, for the narrow column.
       */
      const own = known.conversationId;
      return (
        <div className="flex flex-col items-start gap-2">
          <Outcome icon={<IconCheck className="text-success" />}>
            Started. Any change asks you first.
          </Outcome>
          {own && own !== here ? (
            <Button
              aria-label={`Open: ${title}`}
              render={
                <Link params={{ channelId: own }} to="/channel/$channelId" />
              }
              size="sm"
              variant="outline"
            >
              Open
            </Button>
          ) : null}
        </div>
      );
    }
    if (status === "dismissed")
      return (
        <Outcome icon={<IconEyeOff />}>
          Hidden. It won't be raised again for 30 days.
        </Outcome>
      );
    if (status === "superseded")
      return (
        <Outcome icon={<IconCheck />}>
          Cleared. This no longer needs you.
        </Outcome>
      );
    if (status && /^not[-_ ]?useful$/i.test(status))
      return <Outcome icon={<IconEyeOff />}>Marked not useful.</Outcome>;
    return null;
  })();

  return (
    <Card
      className="my-2 w-full max-w-2xl overflow-hidden"
      data-next-step={toolCallId}
      data-slot="next-step-card"
      data-status={status ?? (running ? "running" : "raised")}
    >
      <div className="flex flex-col gap-2 px-4 py-3.5">
        <div className="flex items-center gap-2">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-md border border-border text-muted-foreground [&_svg]:size-4">
            <IconRadar aria-hidden />
          </span>
          {kind ? <Badge variant={KIND_LOOK[kind]}>{kind}</Badge> : null}
          {now ? <Badge variant="warning">Now</Badge> : null}
        </div>
        <CardTitle className="[overflow-wrap:anywhere]">{title}</CardTitle>
        {rest.trim() ? (
          <p className="whitespace-pre-wrap text-muted-foreground text-sm [overflow-wrap:anywhere]">
            {rest.trim()}
          </p>
        ) : null}
        {/* Joined by MetaLine, so a wrapped line never starts or ends with a "·". */}
        <MetaLine className="text-xs">
          {known?.originBots?.length ? (
            <OriginBots bots={known.originBots} />
          ) : null}
          {known?.sourceApp ? <MetaTag>{known.sourceApp}</MetaTag> : null}
          {link && site ? (
            <a
              className="inline-flex items-center gap-0.5 hover:text-foreground"
              href={link}
              rel="noreferrer"
              target="_blank"
            >
              {`Open ${site}`}
              <IconArrowUpRight aria-hidden className="size-3" />
            </a>
          ) : null}
        </MetaLine>
      </div>
      {footer ? (
        <CardFooter className="border-border border-t px-4 py-3">
          {footer}
        </CardFooter>
      ) : null}
    </Card>
  );
}
