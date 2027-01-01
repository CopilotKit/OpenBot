import { useQuery } from "@tanstack/react-query";
import {
  ASK_BEFORE_LABELS,
  ASK_BEFORE_TITLE,
} from "@/components/approvals/ask-first-copy";
import { connectionName } from "@/lib/ai-connection/describe";
import { providerById } from "@/lib/ai-connection/providers";
import {
  aiConnectionQueryOptions,
  aiConnectionsQueryOptions,
  type ConnectionScope,
  personalAiConnectionQueryOptions,
} from "@/lib/ai-connection/queries";
import type {
  AiConnection,
  AiConnectionEntry,
} from "@/lib/api/generated/model";
import { approvalSettingsOptions } from "@/lib/approvals";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { useNotificationPermission } from "@/lib/notifications/permission";
import {
  type ActivityRow,
  isActiveApp,
  uniqueActivity,
} from "@/lib/onboarding/activity";
import { onboardingAppsQueryOptions } from "@/lib/onboarding/apps";
import type { OnboardingFacts } from "@/lib/onboarding/steps";
import {
  useCurrentOrganizationInWords,
  useCurrentOrganizationName,
} from "@/lib/organizations/queries";
import { connectionsQueryOptions } from "@/lib/plugins/queries";
import { webPushSupport } from "@/lib/web-push/browser";
import { thisBrowserQueryOptions } from "@/lib/web-push/queries";
import { brandMark } from "./brand-marks";

/** Words at the start of a sentence: "your Personal organization" becomes "Your …". */
function capitalised(words: string): string {
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function aiRows(
  scope: ConnectionScope,
  entries: readonly (AiConnection | AiConnectionEntry)[],
): ActivityRow[] {
  return entries.flatMap((entry) =>
    entry.ready && entry.provider
      ? [
          {
            id: `ai:${scope}:${entry.provider}`,
            label: connectionName({
              ...entry,
              provider: entry.provider,
              endpointHost: null,
            }),
            detail: scope === "personal" ? "Just you" : "Organization AI",
            provider: entry.provider,
            sidebarName: providerById(entry.provider)?.name ?? entry.provider,
          },
        ]
      : [],
  );
}

/** Current org-scoped answers, shared with the forms. Drafts never enter the recap. */
export function useSetupActivity(
  facts: OnboardingFacts,
  notificationsConfirmed: boolean,
) {
  const { data: user } = useQuery(currentUserQueryOptions());
  // The row names it by its label; the sentence under the AI says it as a sentence does.
  const organizationName = useCurrentOrganizationName();
  const organizationInWords = useCurrentOrganizationInWords();
  const { data: own } = useQuery(personalAiConnectionQueryOptions());
  const admin = user?.role === "owner" || user?.role === "admin";
  const canAdd = facts.edition === "personal" || admin;
  const personalList = useQuery({
    ...aiConnectionsQueryOptions("personal"),
    enabled: own?.available === true,
  });
  const organizationList = useQuery({
    ...aiConnectionsQueryOptions("organization"),
    enabled: admin,
  });
  const organizationAi = useQuery({
    ...aiConnectionQueryOptions(),
    enabled: admin,
  });
  const apps = useQuery(onboardingAppsQueryOptions(canAdd));
  const connected = useQuery({
    ...connectionsQueryOptions(),
    enabled: facts.appsToOffer > 0,
  });
  const approvals = useQuery({
    ...approvalSettingsOptions(),
    enabled: facts.customRules,
  });
  const webPush = webPushSupport() === "supported";
  const browser = useQuery({
    ...thisBrowserQueryOptions(),
    enabled: webPush,
  });
  const permission = useNotificationPermission();

  const name =
    user?.needsName || user?.name === user?.email
      ? undefined
      : (user?.name ?? undefined);
  const organization = facts.edition === "team" ? organizationName : undefined;
  const rows: ActivityRow[] = organization
    ? [{ id: "organization", label: organization, detail: "Your organization" }]
    : [];

  const mine =
    personalList.data?.connections ?? (own?.connection ? [own.connection] : []);
  rows.push(...aiRows("personal", mine));
  // Their Bots use their own, stopped as it is, and never the organization's in its place.
  const ownStopped =
    own?.uses === "personal" && !mine.some((entry) => entry.ready);
  const shared = aiRows(
    "organization",
    organizationList.data?.connections ??
      (organizationAi.data ? [organizationAi.data] : []),
  );
  rows.push(...shared);
  if (
    !shared.length &&
    !ownStopped &&
    (own?.organization.ready || facts.ai.organizationReady)
  ) {
    rows.push({
      id: "ai:shared",
      sidebarName: "Organization AI",
      label:
        organization && organizationInWords
          ? `${capitalised(organizationInWords)} provides your AI`
          : "Organization AI available",
    });
  }

  for (const app of apps.data ?? []) {
    if (isActiveApp(app.serverId, connected.data?.connections ?? [])) {
      rows.push({
        id: `app:${app.serverId}`,
        label: `${app.title} connected`,
        sidebarName: app.title,
        logo: brandMark(app) ?? app.logo,
      });
    }
  }
  if (facts.customRules && approvals.data?.enabled) {
    // In the words Settings → Approvals and the step itself use (`approval-settings-words.ts`).
    rows.push({
      id: "preference:vigilant",
      label: `${ASK_BEFORE_TITLE}: ${ASK_BEFORE_LABELS.every}`,
    });
  }
  if (
    permission === "granted" &&
    (webPush ? browser.data?.on : notificationsConfirmed)
  ) {
    rows.push({
      id: "preference:notifications",
      label: "Notifications are on",
    });
  }
  return {
    identity: { name, organization, avatarUrl: user?.image },
    rows: uniqueActivity(rows),
  };
}
