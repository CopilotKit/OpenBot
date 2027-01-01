/** Every page Bot settings opens in the panel, by the design's name for it, with its title. */
export const BOT_PAGE_TITLES = {
  setup: "Setup",
  skills: "Skills",
  connectors: "Plugins",
  memory: "Memory",
  activity: "Activity",
  approvals: "Approvals",
  sharing: "Sharing",
  reach: "Notifications",
  identity: "Edit setup",
  model: "Default model",
  agent: "Connected agent",
  bots: "Explore Bots",
  computer: "Computer settings",
  grants: "People and teams",
  fact: "Add fact",
  library: "Artifacts",
  usage: "Usage",
  // Setup's pages for what today's Bot page has and the design doesn't draw (setup-pages.tsx).
  handoffs: "Bots it can ask",
  allowedModels: "Allowed models",
  agentUrl: "Agent URL",
  key: "Key",
  removeKey: "Remove key?",
  reset: "Reset Bot?",
  delete: "Delete Bot?",
  // Setup's files (instructions-files.tsx): INSTRUCTIONS.md, the one with an address.
  instructionsFile: "INSTRUCTIONS.md",
} as const;

export type BotPageScreen = keyof typeof BOT_PAGE_TITLES;
