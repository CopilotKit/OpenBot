import { useQuery } from "@tanstack/react-query";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { botAdminSummaryQueryOptions } from "@/lib/bot-admin/queries";
import { useBotAdmin } from "@/lib/bot-admin/use-bot-admin";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { ownOrganizationsQueryOptions } from "@/lib/organizations/queries";
import { mayOpenSetup, setupChecklistQueryOptions } from "@/lib/setup/queries";
import type { SectionFacts } from "./places";

/**
 * What decides which Settings sections this person has (`sectionShown`), from what the browser
 * already holds: their role, and whether they are in an organization. Until an answer arrives, the
 * section it decides stays out, so nothing shows and then bounces.
 */
export function useSectionFacts(): SectionFacts {
  const user = useQuery(currentUserQueryOptions()).data;
  const organizations = useQuery(ownOrganizationsQueryOptions()).data;
  const admin = isOrganizationAdmin(user?.role);
  const personal =
    organizations?.organizations.find(
      (one) => one.id === organizations.currentId,
    )?.personal === true;
  const botAdmin = useOpensBotAdmin(admin, personal);
  return {
    admin,
    inOrganization: (organizations?.organizations.length ?? 0) > 0,
    botAdmin,
  };
}

/**
 * Whether Bot admin opens for this person here (`SectionFacts.botAdmin`). Never in their Personal
 * organization: it has nobody else to share a Bot with or look after one for. An admin of the
 * organization, yes. Anybody else only when the server lists a Bot they look
 * after (getBotAdminSummary: the Bots they may change, the same verdict as `administers`), so a
 * member with none never sees a way to a page of nothing. Closed while any answer is on its way,
 * and on any failure.
 */
function useOpensBotAdmin(admin: boolean, personal: boolean): boolean {
  const offered = useBotAdmin() && !personal;
  const looksAfter = useQuery({
    ...botAdminSummaryQueryOptions(),
    enabled: offered && !admin,
  }).data?.totals.bots;
  if (!offered) return false;
  return admin || (looksAfter ?? 0) > 0;
}

/**
 * Setup, as today's Settings sidebar has it: who may open it (an admin, or the one person running
 * OpenBot on their own computer), and how many of its rows need setup and say how to fix it, counted
 * only for whom the server answers as the one who can fix them. Never asked for anybody else.
 */
export function useSetup(): { mayOpen: boolean; toFix: number } {
  const user = useQuery(currentUserQueryOptions()).data;
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions()).data;
  const mayOpen = mayOpenSetup(user, capabilities);
  const checklist = useQuery({
    ...setupChecklistQueryOptions(),
    enabled: mayOpen,
  }).data;
  const toFix =
    checklist?.audience === "admin"
      ? checklist.rows.filter(
          (row) => row.status === "needs_setup" && row.fix !== null,
        ).length
      : 0;
  return { mayOpen, toFix };
}

/** "1 needs setup", "3 need setup": a count in words, for a row's end and its accessible name. */
export function setupWords(count: number): string {
  return `${count} ${count === 1 ? "needs" : "need"} setup`;
}
