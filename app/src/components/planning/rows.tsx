import type {
  ButtonHTMLAttributes,
  ComponentType,
  ReactNode,
  SVGProps,
} from "react";
import { IconChevronRight } from "@/components/icons";
import { cn } from "@/lib/utils";

/*
 * THE PLAN PANEL'S ROWS: an icon, a title over a quiet line, and what sits on the right (a chevron,
 * a count, an answer). One shape for every list in the panel, Tasks, Routines, Goals, a routine's
 * runs, so they line up row for row. Sizes are planning.css's, from the design.
 */

type Icon = ComponentType<SVGProps<SVGSVGElement> & { className?: string }>;

export function RowIcon({ icon: Glyph, spin }: { icon: Icon; spin?: boolean }) {
  return (
    <Glyph
      aria-hidden
      className={cn("plan-row-icon", spin ? "animate-spin" : null)}
    />
  );
}

/** A row's words: its title, and its quiet line under it. */
export function RowWords({
  title,
  meta,
  children,
}: {
  title: ReactNode;
  meta?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <span className="plan-row-words">
      <b>{title}</b>
      {meta ? <em>{meta}</em> : null}
      {children}
    </span>
  );
}

/**
 * A goal's progress as a thin bar under its line (the design's progress strip). It sits inside the
 * row's button, whose name already says the numbers (the line above it), so the bar is a picture of
 * them and hidden from assistive technology, as the design's is. `data-filled` carries how full it is.
 */
export function GoalMeter({ filled }: { /** 0 to 100. */ filled: number }) {
  const shown = Math.round(filled * 10) / 10;
  return (
    <span aria-hidden className="plan-meter" data-filled={shown}>
      <i style={{ width: `${shown}%` }} />
    </span>
  );
}

/** The chevron at a row's end: it opens something. */
export function RowChevron() {
  return <IconChevronRight aria-hidden className="plan-row-end" />;
}

/** A row that does something when pressed: a drill-down, a toggle. */
export function PlanRowButton({
  className,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button className={cn("plan-row", className)} type="button" {...props}>
      {children}
    </button>
  );
}

/** A small heading over a group of rows, with an action on its right when it has one. */
export function PlanLine({
  label,
  action,
  id,
}: {
  label: ReactNode;
  action?: ReactNode;
  id?: string;
}) {
  const heading = (
    <h3 className="plan-subhead" id={id}>
      {label}
    </h3>
  );
  if (!action) return heading;
  return (
    <div className="plan-line">
      {heading}
      {action}
    </div>
  );
}

/** A quiet sentence where a list has nothing to show. */
export function PlanEmpty({ children }: { children: ReactNode }) {
  return <p className="plan-empty">{children}</p>;
}

/** The rows after a list, set off by a rule. */
export function AfterList({ children }: { children: ReactNode }) {
  return <div className="plan-after">{children}</div>;
}
