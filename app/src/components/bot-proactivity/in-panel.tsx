import { Link, useNavigate } from "@tanstack/react-router";
import {
  type ComponentProps,
  createContext,
  type ReactElement,
  useContext,
} from "react";
import type { Button } from "@/components/ui/button";

/*
 * A BOT'S PROACTIVITY, ON TODAY'S PAGES OR IN THE NEW DESIGN'S PANEL. Each row of the Proactivity tab
 * opens a page of its own (Reports to, Schedule, Add focus, Add event, What it has learned, a focus's
 * own page), and each of those pages goes back to Proactivity when it is done.
 *
 * Today's design opens them as pages with addresses of their own (`/bots/<id>/proactivity/<page>`,
 * `/routines/check-ins/<id>`). In the new design the Bot's Proactivity is a page of its plan panel
 * (components/planning), so the same rows open the same screens as pages of that panel, with its
 * Back, and an address of their own there too (panel-addresses.tsx). Which one a screen is in is this
 * context: set by the panel's views, absent on today's pages.
 */

/** The pages a Bot's Proactivity opens from its rows, as the panel names them in its address. */
export const PROACTIVITY_SUBPAGES = [
  "reportsTo",
  "schedule",
  "addFocus",
  "addEvent",
  "learned",
  "focus",
] as const;

export type ProactivitySubpage = (typeof PROACTIVITY_SUBPAGES)[number];

export function isProactivitySubpage(
  value: unknown,
): value is ProactivitySubpage {
  return (
    typeof value === "string" &&
    (PROACTIVITY_SUBPAGES as readonly string[]).includes(value)
  );
}

/** What a screen of a Bot's Proactivity does in the panel: open one of its pages, or go back. */
export type ProactivityInPanel = {
  /** Opens one of the pages over this one. `arg` is the focus a focus's page shows. */
  open: (page: ProactivitySubpage, arg?: string) => void;
  /** Back to the page this one was opened from. */
  back: () => void;
};

const InPanel = createContext<ProactivityInPanel | null>(null);

/** Set by the panel's views around the screens they draw. */
export const ProactivityPanelProvider = InPanel.Provider;

/** The panel the screen is drawn in, or null on today's pages. */
export function useProactivityInPanel(): ProactivityInPanel | null {
  return useContext(InPanel);
}

/**
 * What a row that opens one of the pages renders as (an `Item`'s or a `Button`'s `render`): in the
 * panel, a button opening the panel's page; on today's pages, `link`, today's page's address.
 */
export function useOpensPage(): (
  page: ProactivitySubpage,
  link: ReactElement,
  arg?: string,
) => ReactElement {
  const inPanel = useContext(InPanel);
  return (page, link, arg) =>
    inPanel ? (
      <button onClick={() => inPanel.open(page, arg)} type="button" />
    ) : (
      link
    );
}

type ButtonProps = Pick<
  ComponentProps<typeof Button>,
  "onClick" | "render" | "type"
>;

/**
 * Back to the Bot's Proactivity once a page is done or cancelled: in the panel its Back, on today's
 * pages the Proactivity tab's address. `go` goes there; `button` is a Button's props that go there.
 */
export function useBackToProactivity(agentId: string): {
  go: () => void;
  button: ButtonProps;
} {
  const inPanel = useContext(InPanel);
  const navigate = useNavigate();
  const to = {
    params: { agentId },
    to: "/bots/$agentId/proactivity",
  } as const;
  if (inPanel)
    return {
      go: inPanel.back,
      button: { onClick: () => inPanel.back(), type: "button" },
    };
  return {
    go: () => void navigate(to),
    button: { render: (props) => <Link {...to} {...props} /> },
  };
}
