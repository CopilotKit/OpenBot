import github from "@/assets/brands/github.svg";
import gmail from "@/assets/brands/gmail.svg";
import googleCalendar from "@/assets/brands/google-calendar.svg";
import googleDrive from "@/assets/brands/google-drive.svg";
import hubspot from "@/assets/brands/hubspot.svg";
import linear from "@/assets/brands/linear.svg";
import microsoftTeams from "@/assets/brands/microsoft-teams.svg";
import notion from "@/assets/brands/notion.svg";
import outlook from "@/assets/brands/outlook.svg";
import slack from "@/assets/brands/slack.svg";
import { type MostUsed, mostUsedKey } from "@/lib/onboarding/apps";

/**
 * THE TEN MOST USED APPS' OWN MARKS, BUNDLED WITH THE APP. An app from OpenBot's catalogue that
 * isn't added yet has no logo from the server, and a new OpenBot showed a column of letters. These
 * are drawn before the server's logo, so the same app looks the same on every OpenBot and nothing
 * is loaded from outside.
 *
 * Each is its vendor's own mark in its own colors, never recolored, each file under 4 KB; where it
 * came from is written at the top of each file. Like every loaded logo it stands on a white tile in
 * dark mode (`LOGO_TILE` in components/plugins/plugin-logo.tsx). Agreed as content pictures in
 * the 2026-12-14 onboarding spec (docs/design-system.md asks that pictures are agreed and weighed).
 */
export const BRAND_MARK: Record<MostUsed, string> = {
  gmail,
  googlecalendar: googleCalendar,
  slack,
  notion,
  googledrive: googleDrive,
  outlook,
  microsoftteams: microsoftTeams,
  linear,
  github,
  hubspot,
};

/** The bundled mark of one of the ten, or undefined for any other app. */
export function brandMark(app: {
  key: string;
  title?: string;
}): string | undefined {
  const key = mostUsedKey(app);
  return key === null ? undefined : BRAND_MARK[key];
}
