import { Link, useRouter } from "@tanstack/react-router";
import { IconChevronRight } from "@/components/icons";

/** A screen to open, as a link at the foot of a card. */
export type SettingsScreenLink = { to: string; label: string };

/**
 * "Open" and a screen's name, in sentence case: a name that starts with an article or "Your" keeps it
 * lower case mid-sentence ("Open a Bot's page", "Open your bug reports"), as Microsoft's, Google's and
 * Atlassian's style guides refer to a title inside a sentence. Found in the end-to-end check (7 Dec
 * 2026): how_do_i's link read "Open A Bot's page". Never for a name somebody chose, such as a Bot's.
 */
export function openScreen(name: string): string {
  return `Open ${name.replace(/^(A|An|The|Your) /, (word) => word.toLowerCase())}`;
}

/**
 * The link at the foot of every settings card to the screen the setting lives on: "Open Settings ›".
 *
 * One look for every card, the admin cards' and the personal ones'. In the primary colour with a
 * chevron, underlined on hover, as the app's other links to a screen are (What if's "Open Apps", the
 * setup checklist's pages); the chevron is the app's mark for "this opens another screen". An
 * underlined word is the app's link inside a sentence, and these stand on their own line.
 */
/**
 * A screen's address from the server as the router's path and search. A screen opened on a view of
 * its own (`/admin/usage?range=90d`, a page of a Bot's settings `/bots/<id>?settings=memory`): the
 * router takes the path and the view apart, so the address's query is handed over as the screen's
 * search, read the way the router reads an address typed in. Read as plain text, a value that looks
 * like a number (`?days=7`) went back out quoted (`?days=%227%22`), a different address from the
 * screen's own; left in the path, the query was part of the path and no screen matched.
 */
export function useScreenTarget(to: string): {
  path: string;
  search: Record<string, unknown> | undefined;
} {
  const { parseSearch } = useRouter().options;
  const at = to.indexOf("?");
  return {
    path: at < 0 ? to : to.slice(0, at),
    search: at < 0 ? undefined : parseSearch(to.slice(at)),
  };
}

export function ScreenLink({ to, label }: SettingsScreenLink) {
  const { path, search } = useScreenTarget(to);
  // Older server cards name these destinations Apps or Connections.
  let labelForPath = label;
  if (label === "Open Apps" || label === "Open Connectors") {
    if (path === "/admin/plugins") labelForPath = "Open Admin → Connectors";
    if (
      /^\/bots\/[^/]+\/apps$/.test(path) ||
      (/^\/bots\/[^/]+$/.test(path) && search?.settings === "connectors")
    ) {
      labelForPath = "Open Connectors in this Bot’s settings";
    }
  }
  if (
    path === "/connections" &&
    (label === "Open Apps" || label === "Open Connections")
  ) {
    labelForPath = "Open Connectors";
  }
  return (
    <Link
      className="inline-flex items-center gap-0.5 self-start rounded-sm font-medium text-primary text-xs underline-offset-2 outline-none hover:underline focus-visible:underline focus-visible:ring-3 focus-visible:ring-ring"
      data-screen-link
      to={path as never}
      {...(search ? { search: search as never } : {})}
    >
      {labelForPath}
      <IconChevronRight aria-hidden className="size-3.5" />
    </Link>
  );
}

/** Several screens to open, on one line where they fit. */
export function ScreenLinks({
  links,
}: {
  links: readonly SettingsScreenLink[];
}) {
  if (links.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1">
      {links.map((link) => (
        <ScreenLink key={link.to} {...link} />
      ))}
    </div>
  );
}
