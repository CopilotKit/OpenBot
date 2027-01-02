import { type ComponentType, Fragment, type ReactNode } from "react";
import {
  IconAlertTriangle,
  IconInfoCircle,
  IconRobot,
} from "@/components/icons";
import { PluginLogo } from "@/components/plugins/plugin-logo";
import { Item, ItemContent, ItemMedia, ItemTitle } from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { statusFill } from "@/components/ui/status-tint";
import {
  AffectedRows,
  CardLabel,
  CardRows,
  ChangeRows,
  ScreenLinks,
} from "./admin-card-parts";
import type { AdminScreen, ChangeView } from "./admin-tool-results";
import {
  CODE_LABELS,
  type ComponentCode,
  type OrgApp,
} from "./organization-tool-results";

/**
 * The pieces the organization tools' cards are drawn from, beside the admin cards' own
 * (admin-card-parts.tsx): the same bordered rows and labels, plus what only these tools have. The
 * code a component puts in front of people, the Bots an app is taken from, and a line that says a
 * change can't be undone.
 *
 * Stacked for the chat column: every section is full width, one under another.
 */

type IconLike = ComponentType<{ className?: string }>;

/** An app's logo as the header's and the rows' mark, drawn as Apps draws it (`PluginLogo`). */
export function appMark(app: OrgApp | undefined, fallback: IconLike): IconLike {
  if (!app) return fallback;
  // biome-ignore lint/correctness/noComponentHookFactories: its callers keep it in useMemo over the app, so it changes identity only when the app does.
  return function AppMark() {
    return <PluginLogo appId={app.id} logo={app.logo} name={app.title} />;
  };
}

/** The rows of a list inside a card, divided as the screens divide them. */
export function ListRows<T>({
  rows,
  keyOf,
  children,
  label,
}: {
  rows: readonly T[];
  keyOf: (row: T) => string;
  children: (row: T) => ReactNode;
  /** What the list is, for a screen reader. */
  label: string;
}) {
  return (
    <CardRows>
      <ul aria-label={label}>
        {rows.map((row, index) => (
          <li key={keyOf(row)}>
            {index > 0 ? <Separator /> : null}
            {children(row)}
          </li>
        ))}
      </ul>
    </CardRows>
  );
}

/** A list read that found nothing, in a sentence. */
export function NothingListed({ children }: { children: ReactNode }) {
  return <p className="text-muted-foreground text-sm">{children}</p>;
}

/** A short line under a list or a change, with a small mark in front. */
export function NoteLine({
  children,
  icon: Icon = IconInfoCircle,
}: {
  children: ReactNode;
  icon?: IconLike;
}) {
  return (
    <p className="flex items-start gap-1.5 text-muted-foreground text-xs">
      <Icon className="mt-px size-3.5 shrink-0" />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  );
}

/**
 * What can't be taken back, said where the change is decided and where it was made: a key revoked,
 * a computer reset, a team deleted. In the destructive tint the app uses for what deletes.
 */
export function CantUndo({ children }: { children: ReactNode }) {
  return (
    <p
      className={`flex items-start gap-2 rounded-md px-3 py-2 text-destructive text-sm ${statusFill.destructive}`}
      data-cant-undo
    >
      <IconAlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  );
}

const CODE_PARTS = [
  ["html", "HTML"],
  ["css", "CSS"],
  ["javascript", "JavaScript"],
] as const;

/**
 * A component's code, each part as Playground's fields name it, in monospace. Each part scrolls
 * inside its own box, both ways, so a long file never stretches the card or the chat.
 */
export function CodeBlocks({
  code,
  label,
}: {
  code: ComponentCode;
  label: string;
}) {
  const parts = CODE_PARTS.filter(([key]) => code[key].trim() !== "");
  if (parts.length === 0) return null;
  return (
    <div data-component-code>
      <CardLabel>{label}</CardLabel>
      <div className="flex flex-col gap-2">
        {parts.map(([key, name]) => {
          const lines = code[key].replace(/\n+$/, "").split("\n").length;
          return (
            <figure className="min-w-0" data-code={name} key={key}>
              <figcaption className="mb-1 flex items-center justify-between gap-2 text-muted-foreground text-xs">
                <span className="font-medium">{name}</span>
                <span className="tabular-nums">
                  {lines} {lines === 1 ? "line" : "lines"}
                </span>
              </figcaption>
              {/* A region of its own, so a box that scrolls is a stop for Tab and scrolls by keyboard. */}
              <section
                aria-label={`${name} code`}
                className="max-h-48 w-full overflow-auto rounded-md border border-border bg-muted px-3 py-2"
                // biome-ignore lint/a11y/noNoninteractiveTabindex: a box that scrolls must be reachable by keyboard.
                tabIndex={0}
              >
                <pre className="w-max min-w-full whitespace-pre font-mono text-foreground text-xs leading-relaxed">
                  <code>{code[key]}</code>
                </pre>
              </section>
            </figure>
          );
        })}
      </div>
    </div>
  );
}

/** At most this many Bots by name; the rest are counted in a last line. */
const BOTS_SHOWN = 12;

/** The Bots a change reaches, by name, each as a row with the Bot's mark. */
export function BotRows({
  bots,
  label,
}: {
  bots: { names: readonly string[]; count: number };
  label: string;
}) {
  return (
    <NamedRows
      icon={IconRobot}
      label={label}
      names={bots.names}
      noun={["Bot", "Bots"]}
      total={bots.count}
    />
  );
}

/** Things a change reaches by name (Bots, teams), each a row with its mark, the rest counted. */
export function NamedRows({
  names,
  total = names.length,
  label,
  icon: Icon,
  noun,
}: {
  names: readonly string[];
  total?: number;
  label: string;
  icon: IconLike;
  /** One and many: ["Bot", "Bots"]. */
  noun: readonly [string, string];
}) {
  // Two Bots may share a name, so each is keyed by its name and which of that name it is.
  const seen = new Map<string, number>();
  const shown = names.slice(0, BOTS_SHOWN).map((name) => {
    const nth = (seen.get(name) ?? 0) + 1;
    seen.set(name, nth);
    return { name, key: `${name}#${nth}` };
  });
  const more = Math.max(0, total - shown.length);
  if (shown.length === 0 && more === 0) return null;
  return (
    <div data-named={noun[1]}>
      <CardLabel>{label}</CardLabel>
      <CardRows>
        {shown.map(({ name, key }, index) => (
          <Fragment key={key}>
            {index > 0 ? <Separator /> : null}
            <Item size="sm">
              <ItemMedia variant="icon">
                <Icon />
              </ItemMedia>
              <ItemContent className="min-w-0">
                {/* A long name wraps: two Bots may differ only at the end of theirs. */}
                <ItemTitle className="line-clamp-2 w-auto min-w-0 break-words">
                  {name}
                </ItemTitle>
              </ItemContent>
            </Item>
          </Fragment>
        ))}
        {more > 0 ? (
          <>
            {shown.length > 0 ? <Separator /> : null}
            <p className="px-3 py-2.5 text-muted-foreground text-xs">
              {shown.length > 0
                ? `And ${more} more ${more === 1 ? noun[0] : noun[1]}.`
                : `${more} ${more === 1 ? noun[0] : noun[1]}.`}
            </p>
          </>
        ) : null}
      </CardRows>
    </div>
  );
}

/**
 * What a change does, in order: the change in a sentence (the approval card's, whose title names
 * only the tool), what changes, anything the tool shows between (the Bots an app is taken from), who
 * it reaches, the code it puts in front of people, and what can't be undone. Then the screens it
 * shows on, once it's made.
 *
 * A component's code is drawn as code under the rows, never squeezed into a row's value.
 */
export function OrgChangeBody({
  change,
  icon,
  made,
  headline = false,
  between,
  code,
  codeLabel,
  cantUndo,
  after,
  screens,
}: {
  change: ChangeView;
  icon: IconLike;
  /** False while it waits: the labels say what it would do. */
  made: boolean;
  headline?: boolean;
  between?: ReactNode;
  code?: ComponentCode;
  codeLabel?: string;
  cantUndo?: string;
  /** Drawn last, before the links: a note the server sent. */
  after?: ReactNode;
  screens?: readonly AdminScreen[];
}) {
  const changes = code
    ? change.changes.filter((line) => !CODE_LABELS.has(line.label))
    : change.changes;
  return (
    <div className="space-y-3" data-org-change>
      {headline ? (
        <p className="font-medium text-sm [overflow-wrap:anywhere]">
          {change.summary}
        </p>
      ) : null}
      {changes.length > 0 ? (
        <div>
          <CardLabel>
            {made ? "What changes" : "What it would change"}
          </CardLabel>
          <ChangeRows changes={changes} icon={icon} />
        </div>
      ) : null}
      {between}
      {change.affected.summary ? (
        <div>
          <CardLabel>
            {made ? "Who it reaches" : "Who it would reach"}
          </CardLabel>
          <AffectedRows affected={change.affected} />
        </div>
      ) : null}
      {code ? <CodeBlocks code={code} label={codeLabel ?? "Code"} /> : null}
      {cantUndo ? <CantUndo>{cantUndo}</CantUndo> : null}
      {after}
      {screens && screens.length > 0 ? <ScreenLinks screens={screens} /> : null}
    </div>
  );
}
