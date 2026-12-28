import { IconBrowser, IconRobot } from "@/components/icons";
import { Fragment, useCallback, useEffect, useState } from "react";
import { PageRows, PageSection } from "@/components/layout/page-parts";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import type { BotBrowserState } from "../../protocol/messages";
import { ask as askBackground } from "./runtime";

export const BOT_BROWSER_WORDS = {
  section: "Your Bots in this browser",
  description:
    "A Bot can open, read and click pages in this browser, where you're signed in. OpenBot asks you before it uses each site.",
  switch: "Let your Bots use this browser",
  on: (openbot: string) =>
    `On for ${openbot}. A Bot there can use this browser after you approve each site in OpenBot.`,
  off: "Off. A Bot that asks opens a page here where you can allow it.",
  using: (botName: string) => `${botName} is using this browser`,
  tabs: (count: number) =>
    `In ${count} ${count === 1 ? "tab" : "tabs"}, grouped together.`,
  stop: "Stop",
} as const;

/** Keeps a page's view of the Bots in this browser current: asks again whenever what page.browser reads changes. */
function watchBotBrowser(changed: () => void): () => void {
  const listener = (
    changes: Record<string, chrome.storage.StorageChange>,
    area: string,
  ) => {
    if (
      (area === "local" &&
        ("botBrowser" in changes || "connection" in changes)) ||
      (area === "session" && "botSessions" in changes)
    )
      changed();
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}

/**
 * The switch "Let your Bots use this browser", and each Bot using it now with Stop: in the popup (compact) and on the
 * options page. Its own section, so neither page's recording state has to carry it.
 */
export function BotBrowserSection({
  deps,
  compact = false,
  show = "all",
}: {
  deps?: { ask?: typeof askBackground; watch?: typeof watchBotBrowser };
  compact?: boolean;
  /** The popup shows a Bot using the browser at its top, and the switch at its foot. */
  show?: "all" | "sessions" | "switch";
}) {
  const ask = deps?.ask ?? askBackground;
  const watch = deps?.watch ?? watchBotBrowser;
  const [state, setState] = useState<BotBrowserState["browser"] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const answer = await ask<BotBrowserState>({ type: "page.browser" });
    if (answer.ok && "browser" in answer) setState(answer.browser);
  }, [ask]);

  useEffect(() => {
    void refresh();
    return watch(() => void refresh());
  }, [refresh, watch]);

  const act = async (
    message:
      | { type: "page.browser.allow"; on: boolean; connection: string }
      | { type: "page.browser.stop"; sessionId?: string },
  ) => {
    const answer = await ask(message);
    setError(answer.ok ? null : answer.error);
    await refresh();
  };

  if (!state) return null;
  const { connection, openbot } = state;
  const switchRow = (
    <Item size="sm">
      <ItemMedia variant="icon">
        <IconBrowser />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{BOT_BROWSER_WORDS.switch}</ItemTitle>
        <ItemDescription className="line-clamp-none">
          {state.allowed && openbot
            ? BOT_BROWSER_WORDS.on(openbot)
            : BOT_BROWSER_WORDS.off}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <Switch
          aria-label={BOT_BROWSER_WORDS.switch}
          checked={state.allowed}
          disabled={connection === null}
          onCheckedChange={(on) => {
            if (connection !== null)
              void act({ type: "page.browser.allow", on, connection });
          }}
        />
      </ItemActions>
    </Item>
  );
  const sessionRows = state.sessions.map((session, index) => (
    <Fragment key={session.sessionId}>
      {index > 0 && !compact ? <Separator /> : null}
      <Item size="sm" variant={compact ? "muted" : "default"}>
        <ItemMedia variant="icon">
          <IconRobot />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>{BOT_BROWSER_WORDS.using(session.botName)}</ItemTitle>
          <ItemDescription>
            {BOT_BROWSER_WORDS.tabs(session.tabs)}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          <Button
            size="sm"
            variant="outline"
            aria-label={`Stop ${session.botName}`}
            onClick={() =>
              void act({
                type: "page.browser.stop",
                sessionId: session.sessionId,
              })
            }
          >
            {BOT_BROWSER_WORDS.stop}
          </Button>
        </ItemActions>
      </Item>
    </Fragment>
  ));

  const errorLine = error ? (
    <p className="mt-2 text-destructive text-sm" role="alert">
      {error}
    </p>
  ) : null;
  if (show === "sessions") {
    if (state.sessions.length === 0) return null;
    return (
      <div className="mt-6 flex flex-col gap-2" role="status">
        {sessionRows}
        {errorLine}
      </div>
    );
  }
  if (show === "switch")
    return (
      <PageSection className="mt-8">
        <PageRows>{switchRow}</PageRows>
        {errorLine}
      </PageSection>
    );
  return (
    <PageSection
      title={BOT_BROWSER_WORDS.section}
      description={BOT_BROWSER_WORDS.description}
    >
      <PageRows>
        {switchRow}
        {state.sessions.length > 0 ? (
          <>
            <Separator />
            {sessionRows}
          </>
        ) : null}
      </PageRows>
      {errorLine}
    </PageSection>
  );
}
