export type MessageListEmphasis = "agent" | "thread";

export type NarrationPreference = "on" | "off";
/** Whether this person's Bots check in on their behalf at all. */
export type ProactivePreference = "on" | "off";
/**
 * Every skin OpenBot ships. `openbot` is the default and is OpenBot exactly as it is without a
 * skin: no frame of its own, no tokens of its own.
 *
 * Here rather than in the app because the choice is saved on the person's account, so the server
 * has to know which values it may store.
 */
export const SKIN_IDS = [
  "openbot",
  "openduet",
  "opendots",
  "openfuse",
] as const;

export type SkinId = (typeof SKIN_IDS)[number];

export const DEFAULT_SKIN: SkinId = "openbot";

export function isSkinId(value: unknown): value is SkinId {
  return SKIN_IDS.some((id) => id === value);
}

/**
 * Ids a skin was saved under before it was renamed, and the skin each one is now. Accounts and
 * browsers keep whatever was saved, so these are read as the new id rather than rewritten, and a
 * build from before the rename still finds the id it knows.
 */
export const RENAMED_SKIN_IDS = {
  openmuse: "openfuse",
} as const satisfies Record<string, SkinId>;

/** The skin a saved value means today: its own id, a renamed skin's new id, or undefined. */
export function currentSkinId(value: unknown): SkinId | undefined {
  if (isSkinId(value)) return value;
  return Object.entries(RENAMED_SKIN_IDS).find(([old]) => old === value)?.[1];
}

/**
 * How the model picker offers models (app/src/lib/models/picker-mode.ts): `auto` (OpenBot picks),
 * or one of the two ways to choose with Auto off, `all` (every model and its efforts) and
 * `simplified` (a slider of sizes).
 *
 * Here rather than in the app because the choice is saved on the person's account, so the server
 * has to know which values it may store.
 */
export const MODEL_PICKER_MODES = ["auto", "all", "simplified"] as const;
export type ModelPickerMode = (typeof MODEL_PICKER_MODES)[number];
/** The ways to choose with Auto off. */
export const MODEL_PICKER_MANUAL_MODES = ["all", "simplified"] as const;
export type ModelPickerManualMode = (typeof MODEL_PICKER_MANUAL_MODES)[number];

/** The picker's mode, and the way last used with Auto off, which turning Auto off goes back to. */
export type ModelPickerChoice = {
  mode: ModelPickerMode;
  manualMode: ModelPickerManualMode;
};

/**
 * The choice as a server answers it. Its lists can grow, so a mode a later build added reads as a
 * string this build doesn't know (`modelPickerChoice` reads it as no choice).
 */
export type ModelPickerAnswer = {
  mode: ModelPickerMode | (string & {});
  manualMode: ModelPickerManualMode | (string & {});
};

/** The choice a saved value names, or undefined for anything else, a value a later build added included. */
export function modelPickerChoice(
  value: unknown,
): ModelPickerChoice | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { mode, manualMode } = value as Record<string, unknown>;
  const knownMode = MODEL_PICKER_MODES.find((known) => known === mode);
  const knownManual = MODEL_PICKER_MANUAL_MODES.find(
    (known) => known === manualMode,
  );
  if (!knownMode || !knownManual) return undefined;
  return { mode: knownMode, manualMode: knownManual };
}

export type UserPreferences = {
  /** Server-owned first new eligible conversation; shared by both starter Bots. */
  starterTourChannelId?: string;
  /** Set by profile saves so choosing a name finishes the first-run prompt. */
  profileNameSet?: boolean;
  messageListEmphasis: MessageListEmphasis;
  /** Whether this person closed the banner offering help self-hosting OpenBot. */
  selfHostBannerDismissed: boolean;
  /**
   * The notices this person answered, either way, by id (`notices.ts`). A notice here is never shown
   * to them again, on any device they sign in from. Saving one adds it to the list; nothing takes
   * one back off.
   */
  dismissedNotices: string[];
  /**
   * Server-owned: the notices OpenBot would show this person now, worked out on every read from the
   * edition and how they have used OpenBot (`notices.ts`). Never one they dismissed. Absent from a
   * server that works out none.
   */
  noticesDue?: readonly string[];
  /**
   * Whether this person narrates their recordings in OpenBot's Browser: the page listens to their microphone (hosted
   * OpenBot), or the Recorder in their browser does (OpenBot Desktop), only when it is `on`. Null until they chose, which
   * the Browser page asks before their first recording; the microphone stays closed until then.
   */
  narration: NarrationPreference | null;
  /** How OpenBot looks for this person, on every device they sign in from. */
  skin: SkinId;
  /**
   * Check-ins for all of this person's Bots. On by default; `off` stops every Bot's background
   * checks for them before any model call, whatever each Bot's own setting says. Each Bot's own
   * on, off and interval stay as they were, so turning this back on restores them.
   */
  proactive: ProactivePreference;
  /**
   * How the model picker offers models for this person, on every device they sign in from. Null
   * until they choose, when the picker opens on Simplified. Absent from a server from before this,
   * where the app keeps the choice in that browser alone, as it did then.
   */
  modelPicker?: ModelPickerAnswer | null;
};

export const DEFAULT_USER_PREFERENCES: UserPreferences = {
  messageListEmphasis: "thread",
  selfHostBannerDismissed: false,
  dismissedNotices: [],
  narration: null,
  skin: DEFAULT_SKIN,
  proactive: "on",
  modelPicker: null,
};
