import type { ComponentType } from "react";
import { Badge, type Tone } from "@/components/gallery/frame";
import {
  IconShieldCheck,
  IconShieldExclamation,
  IconShieldX,
} from "@/components/icons";
import { statusFill } from "@/components/ui/status-tint";
import { cn } from "@/lib/utils";
import type {
  Protection,
  ProtectionDirection,
} from "./governance-tool-results";

/**
 * Which way a change to a security control moves protection, said the same way everywhere: on the
 * approval card while the change waits, on the card it leaves once made, and on a draft read before
 * it is saved.
 *
 * WHY IT IS LOUD. These changes decide what every Bot may do without asking, and the main risk is a
 * Bot told by an email or a web page to loosen one. The approval card is the person's last look, so
 * a change that lets more through says so in red, at the top, with the reasons as sentences, and
 * never reads like a routine one. Google Cloud's Policy Simulator sorts a change the same way
 * ("access gained", "potentially gained", "lost"), and GitHub's Primer keeps a danger action's
 * meaning in its words as well as its colour, which is why each badge says what it means in full.
 */

const WORDS: Record<
  ProtectionDirection,
  {
    label: string;
    tone: Tone;
    icon: ComponentType<{ className?: string }>;
    /** The notice's tint and its heading's colour: the badge's own tone, as a block. */
    tint: string;
    ink: string;
  }
> = {
  loosens: {
    label: "Loosens protection",
    tone: "negative",
    icon: IconShieldX,
    tint: statusFill.destructive,
    ink: "text-destructive",
  },
  mixed: {
    label: "Can loosen protection",
    tone: "caution",
    icon: IconShieldExclamation,
    tint: statusFill.warning,
    ink: "text-warning",
  },
  tightens: {
    label: "Tightens protection",
    tone: "positive",
    icon: IconShieldCheck,
    tint: "bg-success/10",
    ink: "text-success",
  },
};

/** The words for a direction, for a test or a line that names it. */
export function protectionWords(direction: ProtectionDirection): string {
  return WORDS[direction].label;
}

/** The badge alone: a shield and the words, in the direction's tone. */
export function ProtectionBadge({
  direction,
}: {
  direction: ProtectionDirection;
}) {
  const { label, tone, icon: Icon } = WORDS[direction];
  return (
    <span className="inline-flex" data-protection-badge={direction}>
      <Badge tone={tone}>
        <span className="inline-flex items-center gap-1">
          <Icon aria-hidden className="size-3.5 shrink-0" />
          {label}
        </span>
      </Badge>
    </span>
  );
}

/**
 * The badge's words as a block, with each reason under it as a sentence: what the approval card and
 * the done card lead with. Nothing for a change that moves protection neither way.
 */
export function ProtectionNotice({
  protection,
  className,
}: {
  protection: Protection | null;
  className?: string;
}) {
  if (!protection) return null;
  const { label, icon: Icon, tint, ink } = WORDS[protection.direction];
  return (
    <div
      className={cn("rounded-lg px-3 py-2.5", tint, className)}
      data-protection={protection.direction}
    >
      <p className={cn("flex items-center gap-1.5 font-medium text-sm", ink)}>
        <Icon aria-hidden className="size-4 shrink-0" />
        {label}
      </p>
      {protection.reasons.length > 0 ? (
        <ul className="mt-1.5 flex flex-col gap-1 ps-5.5 text-foreground text-sm">
          {protection.reasons.map((reason) => (
            <li className="list-disc break-words" key={reason}>
              {reason}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
