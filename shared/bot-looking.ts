/**
 * Whether a Bot looks for the person now, and when it doesn't, why: the one rule every screen, card and
 * phone row that says so reads, so no two of them can disagree.
 *
 * FOUND ON THE TEST BOX (Dec 2026): "Ops Agent" read on in the Chief of Staff's Settings and off on its
 * own Proactivity tab. The Settings row read whether the Chief of Staff covers it; the tab read the Bot's
 * own check-ins. Covered is a choice of its own (the Chief of Staff may ask it to look on its sweeps); it
 * never says the Bot looks. Every reader now asks this rule, from the Bot's own switch, the switch for all
 * the person's Bots and the 14-day pause.
 *
 * NEVER BESIDE ANOTHER SETTING'S SWITCH (dogfooding, 16 Dec 2026). The Chief of Staff's Bots rows showed
 * this badge beside the switch for whether it covers the Bot, and a person read "Proactivity off" as what
 * that switch did. Those rows now say only what their own switch is set to.
 *
 * - `off`: none of its checks is on. Its own switch; nothing else matters until it is on.
 * - `off-for-all`: on, but the person's admin, or they themselves, turned proactivity off for all their
 *   Bots.
 * - `paused`: on, but nothing it raised got an answer for 14 days, so it stopped looking until the person
 *   turns it back on.
 * - `on`: it looks, on its schedule.
 */
export type BotLookingState = "off" | "off-for-all" | "paused" | "on";

export function botLookingState({
  on,
  offForAll,
  paused,
}: {
  /** Whether the Bot's own Proactive switch is on: any of its checks on, or the server's `proactive`. */
  on: boolean;
  /** Whether proactivity is off for all the person's Bots, by their admin or by them. */
  offForAll: boolean;
  /** Whether its Proactivity paused for the person after 14 days unanswered. */
  paused: boolean;
}): BotLookingState {
  if (!on) return "off";
  if (offForAll) return "off-for-all";
  if (paused) return "paused";
  return "on";
}

/**
 * What a row that names a Bot says of its proactivity beside its name, and its tone. Null while
 * proactivity is off for all the person's Bots: the notice above the list says that once, for every Bot.
 */
export function botLookingBadge(
  state: BotLookingState,
): { label: string; tone: "on" | "paused" | "off" } | null {
  switch (state) {
    case "on":
      return { label: "Proactivity on", tone: "on" };
    case "paused":
      return { label: "Proactivity paused", tone: "paused" };
    case "off":
      return { label: "Proactivity off", tone: "off" };
    case "off-for-all":
      return null;
  }
}
