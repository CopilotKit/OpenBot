import { useMemo } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { AgentProfile } from "@/lib/agents/queries";
import { arranged } from "@/lib/sidebar-layout/rail-order";
import { useRailModel } from "../bot-rail/rail-model";
import { ListIcon } from "./icons";

/**
 * The person's Bots in their own order, groups flattened, as the rail draws them (the design's
 * pickers list `botOrder.ids()`). Where OpenBot keeps no personal order, the rail's order is today's.
 */
export function useBotsInRailOrder(): AgentProfile[] {
  const { order, profiles } = useRailModel();
  return useMemo(
    () => arranged(order).flatMap((id) => profiles.get(id) ?? []),
    [order, profiles],
  );
}

/**
 * A dialog of the person's Bots to pick one from, with All Bots first when `everyBot`: the design's
 * "Show subthreads from" and, at Home, its "New Subthread", which asks which Bot before the draft
 * opens (HANDOFF: "On Home, require the choice of a recipient").
 */
export function BotChoices({
  title,
  bots,
  chosen,
  everyBot = false,
  open,
  onOpenChange,
  pick,
}: {
  title: string;
  bots: {
    id: string;
    name: string;
    avatarSeed?: string | null;
    finish?: string | null;
  }[];
  /** The one shown now, marked; undefined is All Bots. */
  chosen?: string;
  everyBot?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pick: (botId: string | undefined) => void;
}) {
  const marked = (id: string | undefined) =>
    everyBot && id === chosen ? "true" : undefined;
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="bot-choices">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <DialogBody className="bot-choice-list">
          {everyBot ? (
            <button
              aria-current={marked(undefined)}
              className="bot-choice"
              data-bot-choice=""
              onClick={() => pick(undefined)}
              type="button"
            >
              <span aria-hidden="true" className="choice-mark">
                <ListIcon.everyBot />
              </span>
              <span className="choice-name">All Bots</span>
              {marked(undefined) ? <ListIcon.check aria-hidden="true" /> : null}
            </button>
          ) : null}
          {bots.map((bot) => (
            <button
              aria-current={marked(bot.id)}
              className="bot-choice"
              data-bot-choice={bot.id}
              key={bot.id}
              onClick={() => pick(bot.id)}
              type="button"
            >
              <span aria-hidden="true" className="choice-mark">
                <BotOrb
                  name={bot.name}
                  seed={bot.avatarSeed || null}
                  finish={bot.finish}
                  size={24}
                />
              </span>
              <span className="choice-name" dir="auto">
                {bot.name}
              </span>
              {marked(bot.id) ? <ListIcon.check aria-hidden="true" /> : null}
            </button>
          ))}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
