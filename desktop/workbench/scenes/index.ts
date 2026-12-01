import type { Scene } from "./types";
export const SCENES: readonly Scene[] = [
  {
    id: "setup",
    title: "Setup",
    group: "Setup",
    // A first run you can click through: sign in, the agreement, then setup (states.ts).
    start: { hash: "#first-run", search: "" },
  },
  {
    id: "setup-status",
    title: "Local status",
    group: "Setup",
    start: { hash: "#status", search: "" },
  },
  {
    id: "setup-update",
    title: "Update",
    group: "Setup",
    // An update running on this computer: its stages in the sidebar, the download in the page.
    start: { hash: "#updating", search: "" },
  },
  {
    id: "setup-update-no-room",
    title: "Update: no room",
    group: "Setup",
    start: { hash: "#update-short", search: "" },
  },
];
