/**
 * The icons a Bot can put on a typed artifact (a slide's cards, for now), by name.
 *
 * WHY A LIST. Claude's first-shot deck puts a line icon on every card ("OpenBot's GTM", read 16 Dec
 * 2026), and so do Gamma's card layouts; OpenBot's decks had none, because no block could carry one.
 * The names are the plain words a model reaches for ("rocket", "users", "cake"), each drawn in the
 * app with the one icon set every OpenBot app uses (Hugeicons' free set, docs/design-system.md), so
 * an icon on a slide looks like an icon in the app. A fixed list rather than any of the set's fifteen
 * thousand names: a save with a name that isn't here is refused with the list, as every other enum
 * on a typed kind is, and the renderer never meets a name it can't draw.
 *
 * Broad on purpose: business and strategy, money, people, places, technology, and the everyday
 * subjects people make decks about (a party, a trip, a class), so most cards find a fitting one.
 */
export const ARTIFACT_ICONS = [
  // Strategy and results
  "target",
  "rocket",
  "idea",
  "sparkles",
  "star",
  "flag",
  "trophy",
  "award",
  "crown",
  "check",
  "compass",
  "route",
  "repeat",
  "puzzle",
  "layers",
  "bolt",
  // Figures and charts
  "chart-bar",
  "chart-line",
  "chart-pie",
  "trending-up",
  "trending-down",
  "analytics",
  "percent",
  "scale",
  // Money
  "money",
  "banknote",
  "wallet",
  "credit-card",
  "piggy-bank",
  "receipt",
  "bank",
  // People and talk
  "user",
  "users",
  "team",
  "handshake",
  "megaphone",
  "chat",
  "mail",
  "phone",
  "smile",
  "heart",
  // Places and work
  "building",
  "briefcase",
  "store",
  "cart",
  "package",
  "truck",
  "car",
  "plane",
  "globe",
  "location",
  "map",
  "home",
  "calendar",
  "clock",
  "timer",
  // Safety and control
  "shield",
  "lock",
  "key",
  "eye",
  "alert",
  "info",
  "question",
  "settings",
  "tool",
  // Technology
  "code",
  "cpu",
  "database",
  "cloud",
  "server",
  "robot",
  "link",
  "search",
  "document",
  "book",
  "presentation",
  // Everyday life
  "school",
  "gift",
  "cake",
  "balloon",
  "party",
  "music",
  "game",
  "food",
  "pizza",
  "camera",
  "image",
  "palette",
  "leaf",
  "sun",
] as const;

export type ArtifactIconName = (typeof ARTIFACT_ICONS)[number];
