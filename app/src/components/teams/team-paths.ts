import { linkOptions } from "@tanstack/react-router";

/** The frame the team pages are drawn in: Settings', or Admin's. */
export type TeamsShell = "settings" | "admin";

/**
 * Where the team pages link to, given the frame they are in. Everybody opens Teams in Settings at
 * `/settings/teams`, next to the organization the teams are part of; an admin also opens the same
 * pages inside Admin at `/admin/teams`. Every link between them (a team, New team, back to the
 * list, after a create or a delete) goes through here, so a page opened in Admin stays in Admin and
 * one opened in Settings stays in Settings. The old `/teams` addresses forward to Settings.
 */
export function teamPaths(shell: TeamsShell) {
  if (shell === "admin") {
    return {
      list: () => linkOptions({ to: "/admin/teams" }),
      newTeam: () => linkOptions({ to: "/admin/teams/new" }),
      team: (teamId: string) =>
        linkOptions({ to: "/admin/teams/$teamId", params: { teamId } }),
    };
  }
  return {
    list: () => linkOptions({ to: "/settings/teams" }),
    newTeam: () => linkOptions({ to: "/settings/teams/new" }),
    team: (teamId: string) =>
      linkOptions({ to: "/settings/teams/$teamId", params: { teamId } }),
  };
}

export type TeamPaths = ReturnType<typeof teamPaths>;

/** The back button on a team's page and on New team: to the list, in the same frame. */
export function backToTeams(paths: TeamPaths) {
  return { label: "Teams", linkProps: paths.list() };
}
