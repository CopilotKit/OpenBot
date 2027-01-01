import type { SkinId } from "@openbot/shared/user-preferences";
import type { ComponentType, ReactNode } from "react";

/*
 * The ids live in `shared/` because the choice is saved on the person's account and the server
 * checks it. They are re-exported here so a skin reads them from beside its own type.
 */
export {
  currentSkinId,
  DEFAULT_SKIN,
  SKIN_IDS,
  type SkinId,
} from "@openbot/shared/user-preferences";

export type Skin = {
  id: SkinId;
  /** The product name this skin presents as, shown in the picker and inside its own frame. */
  name: string;
  /** One line for the picker. */
  description: string;
  /**
   * Replaces OpenBot's sidebar frame around every page under `/_authed/_app`. It must render
   * `children` (the page) and must give the person a way to reach Settings, so a skin can always
   * be switched back. Absent, the page keeps OpenBot's own frame.
   */
  Frame?: ComponentType<{ children: ReactNode }>;
  /**
   * How this skin draws a Bot: as its orb, with the orb, name and role at the top of a conversation,
   * or as the generated face. Absent, a face.
   */
  botLook?: "orb" | "face";
  /**
   * Screens only this skin has, served at `/s/<key>`. They draw OpenBot's existing data; a skin
   * adds no endpoint. A key the active skin does not have goes home.
   */
  screens?: Record<string, ComponentType>;
  /**
   * The skin in the new design: a variant of the new design's frame (`RedesignFrame`), drawn from
   * its tokens, its lists and its side panel. `Frame` above is the skin in today's design, which goes
   * at 1.5 with the rest of today's frame. Absent, the new design's frame as it is.
   */
  variant?: SkinVariant;
};

/**
 * Where a page sits in a skin's frame: `phone` a column the width of a phone, `column` the skin's
 * wider reading column, `page` the width the page gives itself.
 */
export type SkinColumn = "phone" | "column" | "page";

/**
 * A skin as a variant of the new design's frame. It keeps the frame's one live connection, its
 * lists, its side panel, its pages and its message box; it changes which of the frame's parts show,
 * what chrome sits around the page, how wide the page is, and its own type and shapes (its CSS,
 * scoped to `:root[data-redesign][data-skin="<id>"]`).
 *
 * A variant never opens a connection of its own, and reads only what the frame and its pages read.
 */
export type SkinVariant = {
  /**
   * Whether the frame's Bot rail and subthread list show. `hidden`: the skin's own chrome reaches
   * the Bots and the subthreads, through the frame's own lists in its side panel.
   */
  rails: "shown" | "hidden";
  /**
   * Drawn at the top of the page's column, above the notices. The rails toggle is never drawn in a
   * page's head below it, so that head keeps no room for one.
   */
  Top?: ComponentType;
  /**
   * What `Top` names, so a conversation's own head doesn't name it a second time under it: `bot`,
   * the Bot at the centre of the bar, which heads a Bot's main chat (OpenFuse); `page`, the page the
   * person is on, which heads every conversation (OpenDots' breadcrumb). The head keeps its tools and
   * its heading for screen readers. Absent, `Top` names neither and the head shows its own.
   */
  names?: "bot" | "page";
  /** Drawn at the foot of the page's column (a tab bar). */
  Bottom?: ComponentType;
  /** How wide the page's column is at `pathname`. Absent, `page` everywhere. */
  column?: (pathname: string, search: Record<string, unknown>) => SkinColumn;
  /**
   * On a phone, the skin's own tabs stand in for the new design's tab bar. The phone's other parts
   * (the swipe back, the keyboard notice) stay.
   */
  ownsPhoneTabs?: boolean;
};

/**
 * Whether a skin draws its own frame around the pages in today's design, as `Skin.Frame` says. In
 * the new design every skin is a variant of the new frame (`Skin.variant`). The app's frame
 * skeleton asks this instead of reading the skins, whose frames would otherwise be pulled into the
 * main script. It must agree with which skins define a `Frame`; skins.test.ts checks that.
 */
export function skinDrawsOwnFrame(id: SkinId): boolean {
  return id !== "openbot";
}

/*
 * WHAT A SCREEN READS OF A SKIN WITHOUT DRAWING IT. The registry (registry.ts) brings every skin's
 * frame, screens and variant, and through them approvals, Markdown and the rest, so a part drawn on
 * every page that imported it to ask one fact (the rails toggle, the signed-in layout) put all of it
 * into Settings' and Admin's first load. These answer from the id alone, as `skinDrawsOwnFrame` does;
 * skins.test.ts holds each to the registry.
 */

/** Whether the skin's variant draws its own bar over the page (`SkinVariant.Top`). */
export function skinDrawsTopBar(id: SkinId): boolean {
  return id !== "openbot";
}

/** How the skin draws a Bot (`Skin.botLook`): OpenBot's own look as its orb, the others a face. */
export function skinBotLook(id: SkinId): "orb" | "face" {
  return id === "openbot" ? "orb" : "face";
}
