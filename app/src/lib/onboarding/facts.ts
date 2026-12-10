import { useQuery } from "@tanstack/react-query";
import {
  aiConnectionQueryOptions,
  personalAiConnectionQueryOptions,
} from "@/lib/ai-connection/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { desktopShell } from "@/lib/desktop/shell";
import { myCapabilitiesQueryOptions } from "@/lib/enterprise/queries";
import { useNotificationPermission } from "@/lib/notifications/permission";
import { serviceTermsQueryOptions } from "@/lib/service-terms/queries";
import { webPushSupport } from "@/lib/web-push/browser";
import { thisBrowserQueryOptions } from "@/lib/web-push/queries";
import { onboardingAppsQueryOptions } from "./apps";
import type { OnboardingFacts } from "./steps";

/**
 * What decides a person's onboarding steps, read from the server's answers.
 *
 * NEVER FROM A MISSING ANSWER. `facts` stays undefined until every answer is in, so nobody skips a
 * step they should see, or sees OpenBot for Business by mistake, because a read was slow. A read
 * that fails gives `error`, and `retry` asks again for what failed.
 *
 * The organization's AI is read only by an owner or admin: the server refuses it to anybody else.
 * Whether this browser can notify is the one read that never holds anything: unanswered or failed,
 * it reads as no, and the preferences step offers only what else it has.
 */
export function useOnboardingFacts(): {
  facts: OnboardingFacts | undefined;
  error: Error | null;
  retry: () => void;
} {
  const me = useQuery(currentUserQueryOptions());
  const terms = useQuery(serviceTermsQueryOptions());
  const deployment = useQuery(deploymentCapabilitiesQueryOptions());
  const personal = useQuery(personalAiConnectionQueryOptions());
  const mine = useQuery(myCapabilitiesQueryOptions());

  const user = me.data ?? undefined;
  const role = user?.role;
  const admin = role !== undefined && role !== "member";
  const organization = useQuery({
    ...aiConnectionQueryOptions(),
    enabled: admin,
  });

  const edition = deployment.data?.edition === "personal" ? "personal" : "team";
  const canAdd = edition === "personal" || admin;
  const apps = useQuery({
    ...onboardingAppsQueryOptions(canAdd),
    enabled: user !== undefined && deployment.data !== undefined,
  });

  const support = webPushSupport();
  const permission = useNotificationPermission();
  const browser = useQuery({
    ...thisBrowserQueryOptions(),
    enabled: support === "supported",
  });
  // What `useNotificationsOffer` offers: something to turn on, or the iPhone's step first.
  const notificationsSupported =
    support === "home-screen-first" || support === "newer-ios-first"
      ? true
      : support === "supported"
        ? permission !== "denied" && browser.data?.on === false
        : permission === "default";
  const notificationsPending =
    support === "supported" && browser.isPending && !browser.isError;

  const reads = [
    me,
    terms,
    deployment,
    personal,
    mine,
    apps,
    ...(admin ? [organization] : []),
  ];
  const failed = reads.filter(
    (read) => read.isError && read.data === undefined,
  );
  const error = failed[0]?.error ?? null;
  const retry = () => {
    for (const read of failed) void read.refetch();
  };

  if (
    !user ||
    !role ||
    !terms.data ||
    !deployment.data ||
    personal.data === undefined ||
    !mine.data ||
    !apps.data ||
    (admin && organization.data === undefined) ||
    notificationsPending
  ) {
    return { facts: undefined, error, retry };
  }

  const own = personal.data;
  const theirs = admin ? organization.data : null;
  const organizationReady = own?.organization.ready ?? theirs?.ready ?? false;
  const uses =
    own?.uses === "personal" || own?.uses === "organization"
      ? own.uses
      : !own && organizationReady
        ? "organization"
        : "none";

  return {
    facts: {
      terms: terms.data.current !== null,
      edition,
      inDesktop: desktopShell() !== null,
      role,
      localEvaluation: deployment.data.localEvaluation === true,
      ai: {
        uses,
        required: own?.required === true,
        personalAllowed: own?.available === true,
        organizationReady,
        organizationEditable: admin && theirs?.editable === true,
      },
      appsToOffer: apps.data.length,
      customRules: mine.data.capabilities.customRules === true,
      notificationsSupported,
    },
    error,
    retry,
  };
}
