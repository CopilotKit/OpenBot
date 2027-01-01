import { useQuery } from "@tanstack/react-query";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { ownOrganizationsQueryOptions } from "@/lib/organizations/queries";
import { mayOpenSetup, setupChecklistQueryOptions } from "@/lib/setup/queries";
import type { SectionFacts } from "./places";

/**
 * What decides which Settings sections this person has (`sectionShown`), from what the browser
 * already holds: their role, whether they are in an organization, and whether the server keeps token
 * counts. Until an answer arrives, the section it decides stays out, so nothing shows and then bounces.
 */
export function useSectionFacts(): SectionFacts {
  const user = useQuery(currentUserQueryOptions()).data;
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions()).data;
  const organizations = useQuery(ownOrganizationsQueryOptions()).data;
  return {
    admin: isOrganizationAdmin(user?.role),
    inOrganization: (organizations?.organizations.length ?? 0) > 0,
    tokenUsage: capabilities?.tokenUsage === true,
  };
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
