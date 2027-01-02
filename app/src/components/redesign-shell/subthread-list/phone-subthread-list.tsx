import {
  type ReactNode,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { useStartSubthread } from "@/components/main-chat/use-start-subthread";
import { Button } from "@/components/ui/button";
import type { ShellScope } from "../shell-state";
import { useSidePanel } from "../side-panel/side-panel";
import { BotChoices, useBotsInRailOrder } from "./bot-choices";
import { ListIcon } from "./icons";
import type { WrapRow } from "./row";
import { ScopedList } from "./subthread-list";
import { scopeKey } from "./use-subthreads";

/**
 * THE PHONE'S SUBTHREADS, full screen in the side panel (the Subthreads tab opens it). Its title
 * says whose subthreads are shown, All Bots or one Bot, and chooses another; a Bot's main chat, its
 * settings and New Subthread sit above the list; then the same sections, rows and empty texts as the
 * column's list. Opening a subthread, a chat or a Bot's settings closes the panel onto that page.
 *
 * The head's New Subthread (`phoneSubthreadListActions`) is there at All Bots only: a Bot's own sits
 * in its tools. Only one phone list is shown at a time, so the Bot it shows is kept here for both.
 */

/** The Bot the phone list shows, or undefined for All Bots. */
let shown: string | undefined;
const listeners = new Set<() => void>();
function show(botId: string | undefined) {
  shown = botId;
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
const useShownBot = () =>
  useSyncExternalStore(
    subscribe,
    () => shown,
    () => undefined,
  );

/**
 * The phone's Subthreads. `botId` is the Bot it starts on (none: All Bots); the title chooses
 * another. `wrapRow` draws something around each row, such as a swipe that pins.
 */
export function PhoneSubthreadList({
  botId,
  wrapRow,
}: {
  botId?: string;
  wrapRow?: WrapRow;
}) {
  // The Bot it opens on; after that the title (`PhoneSubthreadTitle`) chooses.
  useLayoutEffect(() => show(botId), [botId]);
  const chosen = useShownBot();
  const scope: ShellScope = chosen
    ? { kind: "bot", botId: chosen }
    : { kind: "home" };
  return (
    <nav
      aria-label="Subthreads"
      className="phone-subthreads"
      id="phoneSubthreads"
    >
      <ScopedList key={scopeKey(scope)} phone scope={scope} wrapRow={wrapRow} />
    </nav>
  );
}

/**
 * The panel's title on the phone's Subthreads, as the design draws it: whose subthreads are shown,
 * All Bots or one Bot, as a button that chooses another.
 */
export function PhoneSubthreadTitle() {
  const chosen = useShownBot();
  const [choosing, setChoosing] = useState(false);
  const bots = useBotsInRailOrder();
  const name = bots.find((bot) => bot.id === chosen)?.name ?? "";
  return (
    <>
      <button
        aria-description={
          chosen ? `Showing ${name}. Choose a different Bot.` : undefined
        }
        aria-haspopup="dialog"
        className="byBot"
        data-choose-scope=""
        onClick={() => setChoosing(true)}
        title="Show subthreads by Bot"
        type="button"
      >
        <span>{chosen ? name : "All Bots"}</span>
        <ListIcon.choose aria-hidden="true" />
      </button>
      <BotChoices
        bots={bots}
        chosen={chosen}
        everyBot
        onOpenChange={setChoosing}
        open={choosing}
        pick={(next) => {
          setChoosing(false);
          show(next);
        }}
        title="Show subthreads from"
      />
    </>
  );
}

/** The panel head's own controls for the phone's Subthreads: New Subthread, at All Bots. */
export function phoneSubthreadListActions(): ReactNode {
  return <NewSubthreadAction />;
}

/** New Subthread at All Bots: choose the Bot, then write to it, still in the list of every Bot. */
function NewSubthreadAction() {
  const botId = useShownBot();
  const bots = useBotsInRailOrder();
  const newSubthread = useStartSubthread();
  const panel = useSidePanel();
  const [choosing, setChoosing] = useState(false);
  if (botId !== undefined) return null;
  return (
    <>
      <Button
        aria-haspopup="dialog"
        aria-label="New Subthread"
        className="tap:size-11"
        data-new-subthread=""
        onClick={() => setChoosing(true)}
        size="icon"
        title="New Subthread"
        variant="ghost"
      >
        <ListIcon.draft aria-hidden="true" />
      </Button>
      <BotChoices
        bots={bots}
        onOpenChange={setChoosing}
        open={choosing}
        pick={(agent) => {
          setChoosing(false);
          // A subthread of that Bot's main chat, where OpenBot keeps them; New chat otherwise.
          void newSubthread.start(agent, { fromHome: true });
          panel.close({ focus: false });
        }}
        title="New Subthread"
      />
    </>
  );
}
