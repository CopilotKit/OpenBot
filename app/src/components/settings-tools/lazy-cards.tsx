import { lazyRouteComponent } from "@tanstack/react-router";
import { type ComponentProps, type ReactNode, Suspense } from "react";
import type { OwnApprovalBody, SettingsToolCall } from "./settings-tool-card";

/*
 * THE SETTINGS CARDS LOAD WHERE ONE IS DRAWN. There are some eighty of them, with Usage's charts, Bot
 * settings' pages and more behind them, and every conversation imported them to draw the few a turn
 * calls: with the pages their buttons open, about 2 MB of the main chat's script (found in 1.5). So
 * the conversation asks whether a call has a card by its name (carded-names.ts) and draws the card
 * through TanStack Router's `lazyRouteComponent`. The signed-in layout loads them once its page has
 * drawn (`preloadSettingsCards`), and a card still on its way shows the call's own plain line in its
 * place, never a gap. (tanstack.com/router/latest/docs/api/router/lazyRouteComponentFunction,
 * web.dev/articles/code-splitting-suspense)
 */

const SettingsToolCallNow = lazyRouteComponent(
  () => import("./settings-tool-card"),
  "SettingsToolCall",
);
const OwnApprovalBodyNow = lazyRouteComponent(
  () => import("./settings-tool-card"),
  "OwnApprovalBody",
);

/** Load the cards' script, once the page the person is on has drawn. */
export function preloadSettingsCards(): Promise<void> {
  return Promise.all([
    SettingsToolCallNow.preload?.(),
    OwnApprovalBodyNow.preload?.(),
  ]).then(() => undefined);
}

/** A settings call drawn by its card, with `fallback` in its place until the cards have loaded. */
export function LazySettingsToolCall({
  fallback,
  ...call
}: ComponentProps<typeof SettingsToolCall> & { fallback: ReactNode }) {
  return (
    <Suspense fallback={fallback}>
      <SettingsToolCallNow {...call} />
    </Suspense>
  );
}

/**
 * A settings tool's own approval body. Until the cards have loaded it suspends to the card that
 * holds it (InlineApproval, RequestCard), so the card is drawn whole, never without its body.
 */
export function LazyOwnApprovalBody(
  props: ComponentProps<typeof OwnApprovalBody>,
) {
  return <OwnApprovalBodyNow {...props} />;
}
