import { useQuery } from "@tanstack/react-query";
import { Link, useSearch } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { IconArrowLeft } from "@/components/icons";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { useNamedBots } from "@/lib/chief-of-staff/coordinator";
import { useBackTo } from "@/lib/history-trail";
import { pressedKey } from "@/lib/hotkeys/hotkeys";
import { isPlainClick } from "@/lib/link-clicks";
import { usePlanPanel } from "./openers";

/**
 * INBOX'S BACK TO A BOT'S TASKS. A Bot's Tasks tab opens Inbox with where it was opened from
 * (`fromChat`, `fromBot` in Inbox's address, so a reload keeps it). Back, or Escape, returns to that
 * conversation with the Bot's Tasks tab open again, as the design's Inbox does from a Bot's work. The
 * conversation's draft is its own saved draft, so it is there as it was left.
 *
 * Inbox opened any other way (the rail, a link, a notification) has no origin and draws nothing.
 */
export function InboxOrigin() {
  const search = useSearch({ strict: false }) as {
    fromChat?: string;
    fromBot?: string;
  };
  const chat = search.fromChat;
  const botId = search.fromBot;
  const bots = useQuery({ ...agentListQueryOptions(), enabled: !!botId });
  // Named by the one rule: the coordinator's Bot is the checks across Bots in the new design.
  const bot = useNamedBots(bots.data)?.find((one) => one.id === botId);
  const plan = usePlanPanel();
  const link = useRef<HTMLAnchorElement>(null);
  const to = chat
    ? ({ to: "/channel/$channelId", params: { channelId: chat } } as const)
    : undefined;
  const backTo = useBackTo(to);

  // Escape goes Back, as the design's does, unless something in front of the page takes it first.
  useEffect(() => {
    if (!chat) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (pressedKey(event) !== "Escape" || event.defaultPrevented) return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey)
        return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("input, textarea, select, [contenteditable]")) return;
      const back = link.current;
      if (!back?.isConnected || back.closest("[inert]")) return;
      if (
        document.querySelector(
          "[role=dialog], [role=alertdialog], [role=menu], [role=listbox]",
        )
      )
        return;
      event.preventDefault();
      back.click();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [chat]);

  if (!to) return null;
  const name = bot ? `Back to ${bot.name} tasks` : "Back";
  return (
    <Link
      {...to}
      aria-label={name}
      className="inbox-glyph"
      data-inbox-origin=""
      data-page-back=""
      onClick={(event) => {
        if (!isPlainClick(event)) return;
        backTo?.(event);
        if (bot)
          plan.openTasks(
            { id: bot.id, name: bot.name },
            { chat: chat ?? null },
          );
      }}
      ref={link}
      title={name}
    >
      <IconArrowLeft aria-hidden="true" />
    </Link>
  );
}
