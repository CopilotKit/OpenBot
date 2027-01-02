import {
  type KindMark,
  type MarkedEntry,
  rowLead,
} from "@openbot/shared/coordinator";
import { BotOrb } from "@/components/agents/bot-orb";
import {
  IconCircleCheck,
  IconDeviceDesktop,
  IconInbox,
  IconMessage,
  IconShieldCheck,
  IconStack2,
  type Icon as IconType,
} from "@/components/icons";
import { ItemMedia } from "@/components/ui/item";
import { Skeleton } from "@/components/ui/skeleton";

/** The glyph for what an entry is, where no Bot is named: as the phone's row draws it. */
const KIND_GLYPHS: Record<KindMark, IconType> = {
  done: IconCircleCheck,
  approval: IconShieldCheck,
  question: IconMessage,
  computer: IconDeviceDesktop,
  finding: IconInbox,
};

/**
 * WHAT LEADS AN INBOX ROW, AND A FINDING'S PAGE: the Bot's orb, or where no Bot of the person's is
 * behind it, a mark in the app's icon tile (`ItemMedia variant="icon"`) at the orb's size and place.
 * Which one is the shared rule's (`rowLead`, shared/coordinator.ts), so no kind of row is drawn with
 * an empty slot. The checks across Bots are drawn with the design's glyph for "across Bots", the
 * stacked layers Every Bot has in Settings.
 *
 * `pending`: whose it is isn't known yet (the coordinator's state is on its way), so a placeholder
 * holds the place rather than an orb that might be taken away.
 */
export function InboxRowLead({
  entry,
  bot,
  checks,
  pending = false,
  size,
}: {
  entry: MarkedEntry;
  bot:
    | {
        id: string;
        name: string;
        avatarSeed?: string | null;
        finish?: string | null;
      }
    | null
    | undefined;
  checks: boolean;
  pending?: boolean;
  /** The orb's size in px: 28 on a desktop, 22 on a phone. */
  size: number;
}) {
  if (pending)
    return (
      <span
        aria-hidden="true"
        className="inbox-orb"
        data-lead="pending"
        data-slot="inbox-row-lead"
      >
        <Skeleton className="size-full rounded-full" />
      </span>
    );
  const lead = rowLead(entry, bot, checks);
  if (lead.lead === "orb" && bot)
    return (
      <span
        aria-hidden="true"
        className="inbox-orb"
        data-lead="orb"
        data-slot="inbox-row-lead"
      >
        <BotOrb
          finish={bot.finish ?? null}
          name={bot.name}
          seed={bot.avatarSeed ?? null}
          size={size}
        />
      </span>
    );
  const Glyph = lead.lead === "kind" ? KIND_GLYPHS[lead.mark] : IconStack2;
  return (
    <span
      aria-hidden="true"
      className="inbox-orb"
      data-lead={lead.lead}
      data-slot="inbox-row-lead"
    >
      <ItemMedia className="size-full" variant="icon">
        <Glyph className={size >= 28 ? "size-4" : "size-3.5"} />
      </ItemMedia>
    </span>
  );
}
