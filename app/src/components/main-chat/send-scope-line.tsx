import { BotOrb } from "@/components/agents/bot-orb";
import { type SendScope, sendScopeWords } from "@/lib/main-chat/send-scope";
import { SCOPE_TYPE } from "./type";

export type ScopeBot = {
  id: string;
  name: string;
  /** Its own seed; null with no record of the Bot, drawn as the neutral orb. */
  seed: string | null;
  /** The finish somebody chose for the Bot, which wins over its seed's (`botFinish`). */
  finish: string | null | undefined;
};

/**
 * The line above the message box that says what Send will do with the Bots tagged in it: start a
 * subthread with them (in a main chat), add them to this subthread, or message them. Hidden while
 * nothing is tagged, and while the message is a reply (the reply band says where it goes).
 *
 * The design's `#scopeDraft` and `.scopeLine`: 2px 10px 6px around a 24px line of 12px muted text,
 * the tagged Bots' 16px orbs first, the words cut short with an ellipsis rather than wrapped.
 */
export function SendScopeLine({
  scope,
  bots,
}: {
  scope: SendScope;
  bots: ReadonlyMap<string, ScopeBot>;
}) {
  const nameOf = (id: string) => bots.get(id)?.name ?? "";
  const words = sendScopeWords(scope, nameOf);
  return (
    <div
      aria-live="polite"
      className="px-2.5 pt-0.5 pb-1.5"
      data-action={scope.action}
      data-slot="send-scope"
    >
      <div
        className={`flex h-6 min-w-0 items-center gap-1.5 text-muted-foreground ${SCOPE_TYPE}`}
      >
        <span aria-hidden className="flex shrink-0 -space-x-1">
          {scope.botIds.map((id) => {
            const bot = bots.get(id);
            return bot ? (
              <BotOrb
                finish={bot.finish}
                key={id}
                name={bot.name}
                seed={bot.seed}
                size={16}
              />
            ) : null;
          })}
        </span>
        <span className="min-w-0 truncate">{words}</span>
      </div>
    </div>
  );
}
