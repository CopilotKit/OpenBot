import type { DirectoryApp } from "./queries";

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
const matchesCategory: Record<DiscoveryCategory, RegExp> = {
  Communication:
    /communicat|messaging|email|chat|collaboration|slack|discord|outlook|gmail/i,
  "Files & docs":
    /document|file|storage|knowledge|notion|dropbox|google drive|google docs/i,
  Meetings:
    /meeting|conferenc|schedul|calendar|transcription|granola|fireflies|zoom|calendly|fathom/i,
  "Developer tools":
    /develop|engineering|source control|code hosting|software development|github|gitlab|bitbucket|linear|sentry|vercel/i,
};
export function inDiscoveryCategory(
  app: DirectoryApp,
  category: DiscoveryCategory,
) {
  return matchesCategory[category].test(
    [app.title, ...app.categories].join(" "),
  );
}
export function sameAppName(left: string, right: string) {
  const normalize = (name: string) =>
    name.toLowerCase().replace(/[^a-z0-9]/g, "");
  return normalize(left) === normalize(right);
}
