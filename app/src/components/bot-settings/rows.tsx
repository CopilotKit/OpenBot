import { Link, type LinkComponentProps } from "@tanstack/react-router";
import { type ComponentType, type ReactNode, useId } from "react";
import { IconChevronRight } from "@/components/icons";
import { useMedia } from "@/components/redesign-shell/shell-state";
import {
  COMPACT_PANEL,
  useSidePanel,
} from "@/components/redesign-shell/side-panel/side-panel";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

/*
 * The rows of Bot settings and its pages, as the design draws them: a glyph, a title, a line under it
 * or a value at its end, and a chevron.
 */

/** A row's glyph, as the design draws it. */
export type Glyph = ComponentType<{
  "aria-hidden"?: boolean;
  className?: string;
}>;

/** What a row says: its glyph, its title, a line under it or a value at its end, and a chevron. */
function RowBody({
  icon: Icon,
  title,
  sub,
  value,
  mark,
  chevron = true,
}: {
  icon?: Glyph;
  title: string;
  /** The line under the title: words, or a piece that draws them (a conversation's state line). */
  sub?: ReactNode;
  value?: string;
  /** A small mark at the row's end, before its chevron (a conversation's unread dot). */
  mark?: ReactNode;
  chevron?: boolean;
}) {
  return (
    <>
      {Icon ? <Icon aria-hidden className="bot-settings-glyph" /> : null}
      <span className="bot-settings-text">
        <b>{title}</b>
        {sub ? <em>{sub}</em> : null}
      </span>
      {value !== undefined ? (
        <em className="bot-settings-value">{value}</em>
      ) : null}
      {mark}
      {chevron ? (
        <IconChevronRight aria-hidden className="bot-settings-chevron" />
      ) : null}
    </>
  );
}

type RowProps = Parameters<typeof RowBody>[0];

/** A row that opens a screen of the app. */
export function LinkRow({
  link,
  onFollow,
  ...body
}: RowProps & { link: LinkComponentProps; onFollow?: () => void }) {
  return (
    <Link {...link} className="bot-settings-row" onClick={onFollow}>
      <RowBody {...body} />
    </Link>
  );
}

/** A row that does something here, or opens a page of the panel. */
export function ButtonRow({
  onClick,
  disabled,
  busy,
  tone,
  ...body
}: RowProps & {
  onClick: () => void;
  disabled?: boolean;
  /** What the row does is under way (lib/swap-press.ts): said to a screen reader as busy. */
  busy?: boolean;
  /** "danger": a change that can't be undone, drawn in red as the design draws Delete skill. */
  tone?: "danger";
}) {
  return (
    <button
      aria-busy={busy || undefined}
      className="bot-settings-row"
      data-tone={tone}
      disabled={disabled}
      onClick={onClick}
      type="button"
    >
      <RowBody {...body} />
    </button>
  );
}

/**
 * A row that only says something (who a Bot is shared with, where a person's access comes from): the
 * design's row, with nothing to press and no fill on hover. `children` is a control at its end.
 */
export function InfoRow({
  children,
  ...body
}: Omit<RowProps, "chevron"> & { children?: ReactNode }) {
  return (
    <div className="bot-settings-row" data-static="">
      <RowBody {...body} chevron={false} />
      {children}
    </div>
  );
}

/** A row that is a switch: the whole row turns it, and the line under it says what it does. */
export function SwitchRow({
  title,
  sub,
  on,
  disabled,
  onChange,
}: {
  title: string;
  sub?: ReactNode;
  on: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
}) {
  // Named by its title alone; the line under it describes it.
  const id = useId();
  return (
    <button
      aria-checked={on}
      aria-describedby={sub ? `${id}-sub` : undefined}
      aria-labelledby={`${id}-title`}
      className="bot-settings-row"
      data-switch=""
      disabled={disabled}
      onClick={() => onChange(!on)}
      role="switch"
      type="button"
    >
      <span className="bot-settings-text">
        <b id={`${id}-title`}>{title}</b>
        {sub ? <em id={`${id}-sub`}>{sub}</em> : null}
      </span>
      <i aria-hidden className="bot-settings-track" data-on={on} />
    </button>
  );
}

/** One choice of a `SelectRow`: what it saves, and its words. */
export type RowChoice<Value extends string> = {
  value: Value;
  label: string;
};

/**
 * A choice in a row: its label at the start (over it, on a page that stacks them) and the app's
 * menu at the end, 44px tall as the design's. Always the app's `Select`, never a native select:
 * Safari draws a native one about 22px tall whatever its height and padding, and opens the system's
 * list, not the design's (app/tests/no-native-select.test.ts).
 */
export function SelectRow<Value extends string>({
  label,
  name,
  choices,
  value,
  onChange,
  disabled,
  placeholder,
}: {
  /** The words at the row's start, which name the menu unless `name` does. */
  label: ReactNode;
  /** The menu's name when the words at the start are not all of it ("Role for Ana Ruiz"). */
  name?: string;
  choices: readonly RowChoice<Value>[];
  /** The choice made, or null while none is (`placeholder` says what to choose). */
  value: Value | null;
  onChange: (value: Value) => void;
  disabled?: boolean;
  placeholder?: string;
}) {
  const id = useId();
  return (
    <div className="bot-settings-select">
      <span id={`${id}-label`}>{label}</span>
      <Select
        disabled={disabled}
        items={choices}
        onValueChange={(next) => {
          const chosen = choices.find((choice) => choice.value === next);
          if (chosen) onChange(chosen.value);
        }}
        value={value}
      >
        <SelectTrigger
          aria-label={name}
          aria-labelledby={name ? undefined : `${id}-label`}
          className="bot-settings-menu"
          size="row"
        >
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          {choices.map((choice) => (
            <SelectItem key={choice.value} value={choice.value}>
              {choice.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

/**
 * Leaving the panel for a screen of the app: below 1,120px the panel lies over the page, so it closes
 * to show the screen; beside the page it stays.
 */
export function useFollow() {
  const panel = useSidePanel();
  const compact = useMedia(COMPACT_PANEL);
  return () => {
    if (compact) panel.close({ focus: false });
  };
}
