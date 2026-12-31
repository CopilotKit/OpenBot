/**
 * THE SIDE PANEL'S OWN BACK: the way a person came to the panel they see, kept apart from the
 * browser's history and from any screen's own drill-down. A panel can be reached from several
 * places, so Back goes to where this one was opened from, never to the browser's last page.
 *
 * Opening a panel already on the way back unwinds to it: the panel shown must never become its own
 * parent. A launcher that always opens a fresh view drops the older instance, and keeps the panel
 * just left as the one Back goes to.
 */

/** Which panel, and which view of it. */
export type PanelPlace = {
  /** The panel's name ("bot-settings", "artifacts", …). */
  name: string;
  /** Which view of the panel: a screen and its argument, or nothing. */
  view?: { screen?: string; arg?: string | number | null } | null;
  /** The conversation it was opened in, or null. */
  chat: string | null;
  /** The Bot whose rail it was opened in, or null for Home. */
  bot: string | null;
};

/** A panel as it was left: where, its title, where it was scrolled to and what had focus. */
export type PanelFrame = PanelPlace & {
  /** The panel's title, for "Back to {label}". */
  label: string;
  top: number;
  /** The control that had focus in it, by its id. */
  focus: string | null;
  parent: PanelFrame | null;
};

/** What the panel shows now, as `capture` records it. */
export type PanelNow = Omit<PanelFrame, "parent">;

const sameView = (a: PanelPlace["view"], b: PanelPlace["view"]) =>
  (a?.screen ?? null) === (b?.screen ?? null) &&
  Object.is(a?.arg ?? null, b?.arg ?? null);

export class PanelPath {
  private previous: PanelFrame | null = null;

  /**
   * @param fresh Panels a launcher always opens anew (`true` drops an older instance on the way
   *   back, keeping the panel just left as Back's target).
   */
  constructor(
    private readonly fresh: (
      name: string,
      source: PanelFrame,
    ) => boolean = () => false,
  ) {}

  /** The panel shown now as a frame whose parent is the way back, or null when none is shown. */
  capture(now: PanelNow | null): PanelFrame | null {
    if (!now) return null;
    return { ...now, parent: this.previous };
  }

  /**
   * Open `place`, coming from `source` (what `capture` returned before it). Returns the frame being
   * returned to, when `place` is already on the way back, so its scroll and focus can be restored.
   */
  visit(place: PanelPlace, source: PanelFrame | null): PanelFrame | null {
    let child: PanelFrame | null = null;
    for (let f = source; f; child = f, f = f.parent) {
      if (f.name !== place.name || f.chat !== place.chat || f.bot !== place.bot)
        continue;
      if (!sameView(f.view, place.view)) continue;
      if (child && source && this.fresh(place.name, source)) {
        child.parent = f.parent;
        this.previous = source;
        return null;
      }
      this.previous = f.parent;
      return f;
    }
    this.previous = source;
    return null;
  }

  /** Where Back goes, or null when it has nowhere to go. */
  get back(): PanelFrame | null {
    return this.previous;
  }

  /** What Back's tooltip says. */
  backLabel(): string {
    return this.previous ? `Back to ${this.previous.label}` : "Back";
  }

  /** Whether a panel of this name is on the way back. */
  includes(name: string): boolean {
    for (let f = this.previous; f; f = f.parent)
      if (f.name === name) return true;
    return false;
  }

  /** The panel closed: the way back goes with it. */
  clear(): void {
    this.previous = null;
  }
}
