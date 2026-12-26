import {
  Link,
  type LinkOptions,
  type LinkProps,
  useRouter,
} from "@tanstack/react-router";
import type * as React from "react";
import { createContext, useContext } from "react";
import { IconChevronLeft, IconPlus, IconX } from "@/components/icons";
import { useConversationBackLabel } from "@/lib/channels/conversation-name";
import {
  isOutsideApp,
  tabCameFrom,
  useBackTo,
  useOpenedFrom,
} from "@/lib/history-trail";
import { nativeShell } from "@/lib/native-shell/shell";
import { rootTabOf } from "@/lib/native-shell/tab-stacks";
import {
  currentTabRoot,
  goBackInShell,
} from "@/lib/native-shell/use-tab-navigation";
import { cn } from "@/lib/utils";
import { Button } from "../ui/button";
import {
  PageColumn,
  PageHeader,
  type ShellWidth,
  WIDE_COLUMN,
} from "./page-parts";
import { SidebarToggle, useSidebarToggleVisible } from "./sidebar-toggle";

/**
 * The frame every configuration screen sits in.
 *
 * WHAT THIS IS FIXING. Admin was nine pages that shared no layout: four container widths plus three
 * pages with no container at all, four heading sizes, four padding schemes, and a sidebar 20px wider
 * than the rest of the app. Three of those pages imported nothing from `components/ui` and drew
 * their own buttons, inputs and tables. The result did not read as a different screen, it read as a
 * different application — which is the impression an administrator forms at exactly the moment they
 * are deciding whether to trust it with credentials.
 *
 * The shape was never in doubt: Skills and Settings already had it. So this is that shape, extracted
 * once and used everywhere, INCLUDING by Skills and Settings. Leaving those two as hand-written
 * copies would mean three dialects rather than two, and the next screen somebody writes copies
 * whichever it happened to see first.
 */

/** A screen's Back link: where it goes and what it says. */
export type PageBack = {
  linkProps: LinkProps;
  label: string;
  /** Drawn, but not a link: leaving now would lose what the page is waiting on. */
  disabled?: boolean;
};

const DefaultPageBack = createContext<PageBack | null>(null);

/**
 * The Back link a screen gets when it names none of its own. Only where there is no sidebar to go
 * back by: Settings and Admin inside the phone app's native shell lead back to their first page.
 */
export const DefaultPageBackProvider = DefaultPageBack.Provider;

export function PageShell({
  action,
  children,
  className: given,
  description,
  learnMore,
  media,
  title,
  width = "prose",
  stableGutter,
  backButton: ownBackButton,
  close,
}: {
  /** Sits on the title's baseline. For the page's one primary verb, if it has one. */
  action?: React.ReactNode;
  /** A mark beside the title, for a page about one app: its logo tile. */
  media?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  /** One short sentence under the title. */
  description?: React.ReactNode;
  /** The longer explanation, behind "Learn more" after the description. */
  learnMore?: React.ReactNode;
  title: string;
  width?: ShellWidth;
  stableGutter?: boolean;
  backButton?: PageBack;
  /**
   * A page that closes, as a panel over the app does: an X after the action, to where it was opened
   * over. It is the page's one way out, so it draws no Back, its own or the conversation's it was
   * opened from (17 Dec 2026: a Bot's page in Bot admin showed "‹ Conversation" and its X).
   */
  close?: { linkProps: LinkProps; label: string; title: string };
}) {
  // `wide` is the prose column made wider: its class comes after the column's own, and wins.
  const className = width === "wide" ? cn(WIDE_COLUMN, given) : given;
  const pageBack = usePageBack(ownBackButton);
  const fallbackBack = useContext(DefaultPageBack);
  /*
   * In the phone app's native shell every page under a tab's root has Back, even one that names
   * none (Settings, Admin, opened from the Account menu): its tab's stack popped once, where the
   * link's own address is only the fallback (`lib/native-shell/use-tab-navigation.ts`).
   */
  const shell = nativeShell() !== null;
  /*
   * Read only in the shell, and from a router only where there is one: a screen drawn without a
   * router (a test of a settings page) draws exactly as before, outside the shell.
   */
  const router = useRouter({ warn: false });
  const atTabRoot =
    shell &&
    rootTabOf(router?.state.location.pathname ?? window.location.pathname) !==
      null;
  // A page that closes draws no Back, in the shell too: its X is its one way out.
  const back: PageBack | undefined = close
    ? undefined
    : (pageBack ??
      fallbackBack ??
      (shell && !atTabRoot
        ? {
            label: "Back",
            linkProps: { to: (currentTabRoot() ?? "/") as LinkProps["to"] },
          }
        : undefined));
  /*
   * The bar carries the toggle and the Back link, and is drawn when it has at least one of them.
   * The screens with a Back link already drew exactly this bar, so for them nothing changes; what
   * changed is that a sidebar is now reason enough on its own, because the toggle has to sit at the
   * pane's left edge in both states and the prose column is centred — a control inside it would be
   * 400px from the edge it belongs to on a wide screen. Drawing it with neither would be a 56px
   * band holding nothing, which reads as a layout bug rather than as chrome.
   *
   * The question is whether the toggle will DRAW, not whether a sidebar exists: it hides itself on
   * a desktop-width window while the sidebar is already open, which is most of the time on these
   * screens. Asking `useSidebarToggleVisible` rather than re-deriving the condition here is what
   * keeps the two from drifting apart and reintroducing that empty band. It also still answers false
   * on `/assist` and `/link/slack`, which draw PageShell directly under `_authed` with no sidebar
   * provider at all, so there is nothing for a toggle to act on there.
   */
  const showToggle = useSidebarToggleVisible();
  const bar = showToggle || !!back;
  /*
   * The address, without its search: another page opens at its top (`PageColumn`'s `page`). Read
   * as the shell renders, which a new address always makes it do, and from no router at all where a
   * page is drawn outside one (Desktop's setup window draws Settings pages that way): `useRouter`
   * answers nothing there, where `useRouterState` would throw.
   */
  const page = useRouter({ warn: false })?.state.location.pathname;

  const header = (
    <PageHeader
      title={title}
      action={
        close ? (
          <div className="flex items-center gap-2">
            {action}
            <Button
              aria-label={close.label}
              render={(props) => <Link {...close.linkProps} {...props} />}
              size="icon-lg"
              title={close.title}
              variant="outline"
            >
              <IconX />
            </Button>
          </div>
        ) : (
          action
        )
      }
      description={description}
      learnMore={learnMore}
      media={media}
    />
  );

  const barRow = bar ? (
    <div className="max-w-7xl w-full h-14 flex items-center gap-1 px-3">
      {showToggle ? <SidebarToggle /> : null}
      {back ? <PageBackLink back={back} /> : null}
    </div>
  ) : null;

  if (width === "full") {
    return (
      /*
       * Exactly the panel's height, never scrolls. `min-w-0` lets a table wider than the pane scroll
       * inside its own container instead of pushing the page sideways.
       */
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {barRow}
        <div
          className={cn(
            "shrink-0 px-4",
            nativeShell() ? (bar ? "pt-4" : "pt-6") : bar ? "pt-8" : "pt-12",
          )}
        >
          {header}
        </div>
        <div className={cn("mt-6 flex min-h-0 flex-1 flex-col", className)}>
          {children}
        </div>
      </div>
    );
  }

  return (
    <>
      {barRow}
      <PageColumn
        bar={bar}
        className={className}
        page={page}
        stableGutter={stableGutter}
      >
        {header}
        {children}
      </PageColumn>
    </>
  );
}

export type BackButton = {
  linkProps: LinkProps;
  label: string;
  disabled?: boolean;
};

/**
 * Where a page's Back goes, given the page's own (`PageShell`'s `backButton`): to the tab it was
 * opened from (`useBackToTab`), or to the conversation it was opened from (`useBackToOpener`), in
 * place of its own. A page opened from a conversation has a Back even with none of its own.
 */
export function usePageBack(
  own: BackButton | undefined,
): BackButton | undefined {
  return useBackToOpener(useBackToTab(own));
}

/**
 * The Back link every screen reached from another one draws: a ghost button, a chevron and the name
 * of where it goes. `PageShell` draws it in the bar above its header; a full page that is not a
 * `PageShell` (Teach a Bot, whose browser takes the pane) draws this same link above its title, so a
 * screen never needs the sidebar as its only way out. Pass what `usePageBack` answered.
 *
 * The label is often a name somebody chose (a Bot's, on every page under it), and a name can be 80
 * characters. It takes the width it is given and no more, and gives way with an ellipsis, as a long
 * name does in the sidebar; the link still says the whole name to a screen reader.
 */
export function PageBackLink({
  back,
  className,
}: {
  back: BackButton;
  className?: string;
}) {
  /*
   * Back is a link to the page it names. When that page is the one before this in the history, it
   * goes back to it instead, so it comes back as it was left and Forward still returns here.
   */
  const backTo = useBackTo(back.linkProps as LinkOptions);
  /*
   * In the phone app's native shell Back is the tab's own stack popped once, which the app slides
   * (`lib/native-shell/use-tab-navigation.ts`); the link's address is only the fallback, and the
   * browser's history is not asked as well. A whole tap target there: 44px tall in the bar's 56.
   */
  const shell = nativeShell() !== null;
  const backClass = cn("min-w-0 max-w-full shrink", shell && "h-11", className);
  const label = <span className="truncate">{back.label}</span>;
  if (back.disabled)
    return (
      <Button className={backClass} disabled variant="ghost">
        <IconChevronLeft />
        {label}
      </Button>
    );
  return (
    <Button
      className={backClass}
      onClick={
        shell
          ? (event: React.MouseEvent) => {
              if (goBackInShell()) event.preventDefault();
            }
          : undefined
      }
      variant="ghost"
      render={(props) => (
        <Link
          {...back.linkProps}
          {...props}
          onClick={(event) => {
            if (!shell) backTo?.(event);
            props.onClick?.(event);
          }}
        />
      )}
    >
      <IconChevronLeft />
      {label}
    </Button>
  );
}

/**
 * A Back to one tab of a page drawn as tabs (a Bot's, the Chief of Staff's) goes to the tab the
 * screen was opened from, keeping its own label: from a Bot's Settings tab, a Bot's Skills goes back
 * to Settings, not to Overview, the tab its Back names. See `tabCameFrom` in lib/history-trail.ts,
 * which says why. Through the history when that tab is the step before, as every Back here does
 * (`useBackTo`), so it comes back as it was left; opened from anywhere else, the tab it names.
 */
function useBackToTab(own: BackButton | undefined): BackButton | undefined {
  const router = useRouter({ warn: false });
  if (!router || !own || own.disabled) return own;
  const ownPath = router.buildLocation(own.linkProps as never).pathname;
  const cameFrom = tabCameFrom(router, ownPath);
  if (!cameFrom || cameFrom === ownPath) return own;
  return { ...own, linkProps: { to: cameFrom } as unknown as LinkProps };
}

/**
 * A page opened from inside a conversation goes back to it: its Back bar names the conversation
 * and returns there, in place of the page's own parent (Apps, Skills, Setup) or of no Back at all
 * (a Bot's page, Memory). See `useOpenedFrom` in lib/history-trail.ts, which says why. A page whose
 * own Back already goes to that conversation keeps it, with whatever place in it it names.
 * Settings and Admin keep theirs: their Back to app already goes back to the conversation.
 */
function useBackToOpener(own: BackButton | undefined): BackButton | undefined {
  const router = useRouter({ warn: false });
  const opener = useOpenedFrom();
  const label = useConversationBackLabel(opener);
  const here = router?.state.location.pathname ?? "";
  if (!opener || !label || own?.disabled || isOutsideApp(here)) return own;
  const ownPath = own
    ? router?.buildLocation(own.linkProps as never).pathname
    : undefined;
  if (ownPath === opener) return own;
  return { label, linkProps: { to: opener } as unknown as LinkProps };
}

/**
 * A list page's main add action, for `PageShell`'s `action`: one filled button with a plus and a
 * short label ("New Bot", "Add fact"). Drawn here, once, so every list page draws it the same way:
 * the default variant and the page-action size (the layout skill, Procedure 4). It is a link to the
 * screen where the thing is made, or, given `onClick`, opens what the page opens itself.
 *
 * One per page. The same add in an empty state is an outlined `Button size="sm"`, so the page still
 * has one filled button. It lives here, not in `page-parts.tsx`, because a link needs the router and
 * that file imports none.
 */
export function PageAddButton({
  children,
  link,
  onClick,
}: { children: React.ReactNode } & (
  | { link: LinkProps; onClick?: never }
  | { onClick: () => void; link?: never }
)) {
  return link ? (
    <Button render={(props) => <Link {...link} {...props} />} size="lg">
      <IconPlus />
      {children}
    </Button>
  ) : (
    <Button onClick={onClick} size="lg">
      <IconPlus />
      {children}
    </Button>
  );
}

export {
  PageCard,
  PageEmpty,
  PageIntro,
  PageRows,
  PageSection,
  WHOLE_ROWS,
} from "./page-parts";
