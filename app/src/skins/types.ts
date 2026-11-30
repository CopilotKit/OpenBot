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
   * Whether this skin's conversation list draws the icon a person picks for a conversation (its
   * `ChannelAvatar` gets `icon` from `useConversationIcons`). Where it doesn't, the Icon control is
   * not offered in the conversation's panel: the choice would show nowhere. Absent, it isn't drawn.
   */
  conversationIcons?: boolean;
  /**
   * Screens only this skin has, served at `/s/<key>`. They draw OpenBot's existing data; a skin
   * adds no endpoint. A key the active skin does not have goes home.
   */
  screens?: Record<string, ComponentType>;
};

/**
 * Whether a skin draws its own frame around the pages, as `Skin.Frame` says. The app's frame
 * skeleton asks this instead of reading the skins, whose frames would otherwise be pulled into the
 * main script. It must agree with which skins define a `Frame`; skins.test.ts checks that.
 */
export function skinDrawsOwnFrame(id: SkinId): boolean {
  return id !== "openbot";
}
