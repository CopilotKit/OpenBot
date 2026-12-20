import type { AgentProfile } from "./queries";

/**
 * What a link writes in `?bot=` for the person's own Chief of Staff, whoever opens it: one link in
 * an email reaches each person's own, without knowing its id (Onboarding Email 1, 18 Dec 2026).
 */
export const CHIEF_OF_STAFF_LINK = "chief-of-staff";

/**
 * The Bot a link names in `?bot=`, from the person's own roster: its id, or a name for the person's
 * own built-in Bot that is the same in every link. `chief-of-staff` is their Chief of Staff (its Bot
 * comes from `GET .../people/me/chief-of-staff`, `chiefOfStaffBotId`). Any other built-in is named by
 * its id in the install package (`general-assistant`), and means the person's own copy of it.
 *
 * As Slack's `app_redirect?app=` and Teams' `users=28:<bot id>` name a bot by an id that is the same
 * for everyone who opens the link. Undefined when the roster has no such Bot: the box is home's own.
 */
export function linkedBot(
  bot: string | undefined,
  roster: readonly AgentProfile[] | undefined,
  chiefOfStaffBotId?: string,
): AgentProfile | undefined {
  if (!bot || !roster) return undefined;
  const byId = roster.find((agent) => agent.id === bot);
  if (byId) return byId;
  if (bot === CHIEF_OF_STAFF_LINK)
    return chiefOfStaffBotId
      ? roster.find((agent) => agent.id === chiefOfStaffBotId)
      : undefined;
  return roster.find((agent) => agent.mine && agent.packageBotId === bot);
}
