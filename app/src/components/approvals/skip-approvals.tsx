import { useMutation, useQueries, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useId, useState } from "react";
import { CONTROL_CHEVRON } from "@/components/channels/composer/frame";
import type { KeptPick } from "@/components/channels/composer/use-draft-picks";
import {
  IconChevronDown,
  IconSettings,
  IconShieldCheck,
  IconShieldExclamation,
} from "@/components/icons";
import { PageRows } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { statusFill, statusInk } from "@/components/ui/status-tint";
import { Switch } from "@/components/ui/switch";
import {
  type ApprovalMode,
  approvalSettingsOptions,
  botSkipMutationOptions,
  botSkipQueryOptions,
  conversationSkipMutationOptions,
  conversationSkipQueryOptions,
} from "@/lib/approvals";
import { failureSaid } from "@/lib/load-failure";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import {
  MODE_LABELS,
  SKIP_APPROVALS_MEANS,
  SKIP_APPROVALS_OFF,
  SKIP_APPROVALS_STILL_ASKS,
  SKIP_APPROVALS_TITLE,
} from "./ask-first-copy";

/*
 * SKIP APPROVALS, where a person turns it on and where they see it is on.
 *
 * - The message box holds the choice, beside the model, where Claude Cowork and Claude Code keep
 *   theirs. It is this conversation's alone.
 * - While it is on, a line over the message box says so, with Turn off. It has no way to hide it: a
 *   Bot that acts without asking is never something to have forgotten.
 * - A Bot's Approvals page sets it for that Bot, in the person's own conversations with it.
 *
 * What it lifts, and where it may be on at all, is the server's to say. Where it can't be on (a shared
 * conversation, a task from proactivity, an organization that turned it off, a server without it),
 * there is no choice to show.
 */

/** What the person's own approval mode does, for the row that keeps it. */
const MODE_SAYS: Record<ApprovalMode, string> = {
  manual: "Your approval mode. Bots ask you.",
  auto: "Your approval mode. OpenBot's safety check answers for sending, posting, and routine edits.",
};

/** The choice in the message box. A shield, until approvals are skipped: then it says so in words. */
function SkipApprovalsMenu({
  on,
  mode,
  disabled,
  onChange,
  openRequest = 0,
}: {
  on: boolean;
  mode: ApprovalMode;
  disabled?: boolean;
  onChange: (on: boolean) => void;
  /** Changed to open the menu from elsewhere: a narrow Home's message options (`ModelPicker`'s too). */
  openRequest?: number;
}) {
  const now = on ? SKIP_APPROVALS_TITLE : MODE_LABELS[mode];
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (openRequest) setOpen(true);
  }, [openRequest]);
  return (
    <DropdownMenu onOpenChange={setOpen} open={open}>
      <DropdownMenuTrigger
        aria-label={`Approvals: ${now}`}
        className={cn(
          "h-8 shrink-0 gap-1 px-2 font-normal text-muted-foreground",
          on && [statusInk.warning, "hover:text-warning"],
        )}
        data-slot="composer-approvals"
        disabled={disabled}
        render={<Button size="sm" type="button" variant="ghost" />}
        title={`Approvals: ${now}`}
      >
        {on ? (
          <>
            <IconShieldExclamation aria-hidden className="size-4 shrink-0" />
            {/* In a narrow box, on a phone or beside a panel, there is no room for the words beside
                the model and the microphone. The line over the box says them. */}
            <span className="hidden @md/composer-row:inline">
              {SKIP_APPROVALS_TITLE}
            </span>
          </>
        ) : (
          <IconShieldCheck aria-hidden className="size-4 shrink-0" />
        )}
        <IconChevronDown aria-hidden className={CONTROL_CHEVRON} />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        className="w-80 max-w-[calc(100vw-2rem)]"
        side="top"
        sideOffset={8}
      >
        <DropdownMenuRadioGroup
          onValueChange={(next: string) => onChange(next === "skip")}
          value={on ? "skip" : "mode"}
        >
          <DropdownMenuLabel>Approvals in this conversation</DropdownMenuLabel>
          <DropdownMenuRadioItem closeOnClick value="mode">
            <Choice says={MODE_SAYS[mode]} title={MODE_LABELS[mode]} />
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem closeOnClick value="skip">
            <Choice
              says={`${SKIP_APPROVALS_MEANS} ${SKIP_APPROVALS_STILL_ASKS}`}
              title={SKIP_APPROVALS_TITLE}
            />
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem render={<Link to="/settings/approvals" />}>
            <IconSettings aria-hidden />
            Change your approval mode
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Choice({ title, says }: { title: string; says: string }) {
  return (
    <span className="flex min-w-0 flex-col gap-0.5 py-0.5">
      <span className="font-medium">{title}</span>
      <span className="text-muted-foreground text-xs">{says}</span>
    </span>
  );
}

/** The mode the person's Bots work in, for the row that keeps it. */
function useApprovalMode(): ApprovalMode {
  return (
    useQuery(approvalSettingsOptions()).data?.preferences?.effectiveMode ??
    "manual"
  );
}

/** A conversation's own choice, for its message box. */
export function ConversationApprovals({
  threadId,
  disabled,
}: {
  threadId: string;
  disabled?: boolean;
}) {
  const skip = useQuery(conversationSkipQueryOptions(threadId)).data;
  const mode = useApprovalMode();
  const change = useMutation(
    conversationSkipMutationOptions(queryClient, threadId),
  );
  if (!skip?.available) return null;
  return (
    <SkipApprovalsMenu
      disabled={disabled || change.isPending}
      mode={mode}
      // The choice just made shows at once, held still until the server has it.
      on={change.isPending ? change.variables === true : skip.on}
      onChange={(on) => {
        if (on !== skip.on) change.mutate(on);
      }}
    />
  );
}

/**
 * The line over the message box while approvals are skipped: always there, never hidden, with one
 * press to turn it off for this conversation, wherever it was turned on.
 */
export function SkipApprovalsLine({ threadId }: { threadId: string }) {
  const skip = useQuery(conversationSkipQueryOptions(threadId)).data;
  const off = useMutation(
    conversationSkipMutationOptions(queryClient, threadId),
  );
  if (!skip?.on) return null;
  return (
    <section aria-label={SKIP_APPROVALS_TITLE} className="pb-2">
      <div
        className={cn(
          "flex min-w-0 items-center gap-2 rounded-lg border py-1 pr-1 pl-2.5 text-sm",
          statusFill.warning,
        )}
        data-slot="skip-approvals-on"
      >
        <IconShieldExclamation
          aria-hidden
          className="size-4 shrink-0 text-warning"
        />
        <p className="min-w-0 flex-1" role="status">
          <span className="font-medium">Skip approvals is on</span>
          {skip.setBy === "bot" ? " for this Bot." : "."} Bots act without
          asking you.
        </p>
        <Button
          aria-label="Turn off Skip approvals"
          className="shrink-0"
          disabled={off.isPending}
          onClick={() => off.mutate(false)}
          size="xs"
          variant="ghost"
        >
          Turn off
        </Button>
      </div>
      {off.error ? (
        <p className="pt-1 text-destructive text-sm" role="alert">
          {failureSaid(off.error)}
        </p>
      ) : null}
    </section>
  );
}

/**
 * The choice for a conversation that doesn't exist yet: Home's box and a new conversation's. Kept
 * with the unsent message until it makes the conversation, and saved with that before the message
 * runs (`useStartChannel`). Until the person chooses, it follows the Bots the message goes to.
 */
export function useDraftSkipApprovals(
  botIds: readonly string[],
  [kept, keep]: KeptPick<boolean>,
  /** Changed to open the choice from elsewhere (`SkipApprovalsMenu`). */
  openRequest = 0,
) {
  const choice = kept ?? null;
  const settings = useQuery(approvalSettingsOptions()).data;
  const available = settings?.team?.skipApprovalsAvailable === true;
  const mode = useApprovalMode();
  const botSkips = useQueries({
    queries: botIds.map((id) => ({
      ...botSkipQueryOptions(id),
      enabled: available,
    })),
    combine: (reads) => reads.some((read) => read.data?.skipApprovals === true),
  });
  return {
    /**
     * What to save with the conversation: null follows the Bot's own setting. A choice kept from
     * before a reload holds while the settings are still being read, so a message sent at once
     * never runs asking less than the person chose.
     */
    choice: available || !settings ? choice : null,
    picker: available ? (
      <SkipApprovalsMenu
        mode={mode}
        on={choice ?? botSkips}
        onChange={keep}
        openRequest={openRequest}
      />
    ) : null,
  };
}

/**
 * Skip approvals for one Bot, on its Approvals page. Off and said why where the organization has it
 * off. A Bot somebody else owns has no such setting, since its owner can change what it does
 * afterwards, so nothing is shown: a conversation with it has the choice.
 */
export function BotSkipApprovals({ botId }: { botId: string }) {
  const id = useId();
  // Undefined from a server without Skip approvals, which has no setting to show.
  const available = useQuery(approvalSettingsOptions()).data?.team
    ?.skipApprovalsAvailable;
  const bot = useQuery({
    ...botSkipQueryOptions(botId),
    enabled: available !== undefined,
  });
  const change = useMutation(botSkipMutationOptions(queryClient, botId));
  if (available === undefined || (bot.isPending && !bot.error)) return null;
  if (bot.data?.unavailableReason === "not_owner") return null;
  const error = bot.error ?? change.error;
  return (
    <>
      {error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {failureSaid(error)}
        </p>
      ) : null}
      {bot.data ? (
        <div className="mt-6">
          <PageRows>
            <Item size="sm">
              <ItemContent>
                <ItemTitle id={`${id}-title`}>{SKIP_APPROVALS_TITLE}</ItemTitle>
                <ItemDescription
                  className="line-clamp-none"
                  id={`${id}-description`}
                >
                  {bot.data.available
                    ? `In your own conversations with it, this Bot sends, posts, shares, and changes things without asking you, and nothing checks them first. ${SKIP_APPROVALS_STILL_ASKS} Routines and shared conversations still ask.`
                    : SKIP_APPROVALS_OFF}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <Switch
                  aria-describedby={`${id}-description`}
                  aria-labelledby={`${id}-title`}
                  checked={
                    bot.data.available &&
                    (change.isPending
                      ? change.variables
                      : bot.data.skipApprovals)
                  }
                  disabled={!bot.data.available || change.isPending}
                  onCheckedChange={(on) => change.mutate(on)}
                />
              </ItemActions>
            </Item>
          </PageRows>
        </div>
      ) : null}
    </>
  );
}
