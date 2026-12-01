/** Curated shortcuts are resolved against the deployment's own directory. */
export const popularNames = [
  "Slack",
  "Google Drive",
  "Gmail",
  "Notion",
  "GitHub",
  "Linear",
] as const;
export const categories = [
  "Communication",
  "Files & docs",
  "Meetings",
  "Developer tools",
] as const;
export type DiscoveryCategory = (typeof categories)[number];
// The directory searches names and descriptions. Short stems also match related words.
export const categorySearch: Record<DiscoveryCategory, string> = {
  Communication: "messag",
  "Files & docs": "file",
  Meetings: "meeting",
  "Developer tools": "develop",
};
export function sameAppName(left: string, right: string) {
  const normalize = (name: string) =>
    name.toLowerCase().replace(/[^a-z0-9]/g, "");
  return normalize(left) === normalize(right);
}
