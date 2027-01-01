import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { CopyButton } from "@/components/copy-button";
import { IconKey } from "@/components/icons";
import {
  PageCard,
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { MoreTimeRow } from "@/components/licence/more-time-row";
import { PlanRows } from "@/components/licence/plan-rows";
import { ForANewKey, WhenEnded } from "@/components/licence/when-ended";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { useNow } from "@/lib/elapsed";
import { billingStatus } from "@/lib/licence/billing";
import { useBilling } from "@/lib/licence/use-billing";
import {
  MANAGEMENT_PATH,
  paidByNewKey,
  trialOver,
  withTrialKey,
} from "@/lib/licence/billing-words";
import {
  asksForLicence,
  licenceQueryOptions,
  licenceStanding,
} from "@/lib/licence/queries";
import {
  daysLeftText,
  endDay,
  endLabel,
  KEY_GUIDE_URL,
  KEY_PAGE_URL,
  KIND_WORDS,
  LICENSE_SENTENCE,
  LICENSE_TITLE,
  NEXT_KEY,
  NOTHING_NEEDED,
  PAID_LICENSE_SENTENCE,
  PLAN_LICENSE_SENTENCE,
  PLAN_MAY_RUN_LONGER,
  RENEWS,
} from "@/lib/licence/words";
import { loadFailure } from "@/lib/load-failure";

export const Route = createFileRoute("/_authed/admin/license")({
  component: LicensePage,
});

const KEY_COMMAND = "npx --yes copilotkit@latest license --print";
const SIGN_IN_COMMAND = "npx --yes copilotkit@latest login --mode openbot";
/** The chart restarts OpenBot on a new key, and not the backend, so one paste does both. */
const UPGRADE_COMMAND = `helm upgrade openbot oci://ghcr.io/copilotkit/charts/openbot-bundle \\
  --version <the version installed now> \\
  --namespace openbot \\
  --values ~/openbot-values.yaml \\
  --values ~/openbot-secrets.yaml \\
  --timeout 15m &&
kubectl --namespace openbot rollout restart deployment/openbot-intelligence-app-api`;

/**
 * Admin, License: the license an OpenBot a company runs itself works under. What kind it is, the day
 * it ends and the days left, asking for more time, and the steps for the new key when it comes, in the
 * words of the guide the company installed from. Always here, whether or not the bar at the top is.
 *
 * On a paid license the day is its key's. Where the server knows the next key comes by itself, that is
 * said first; anywhere else, that the plan may run longer and a new key is needed before then.
 *
 * Where the company has no license of its own (OpenBot Cloud, the OpenBot that OpenBot Desktop runs,
 * one started on a project key, an older server) nothing is asked and the page says so; Admin doesn't
 * list it there.
 */
export function LicensePage() {
  const user = useQuery(currentUserQueryOptions()).data;
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  const asks = asksForLicence(capabilities.data, user?.role);
  const licence = useQuery({ ...licenceQueryOptions(), enabled: asks });
  const { billing, isPending: billingPending } = useBilling();
  const now = useNow(60_000, Boolean(licence.data));

  if (capabilities.isPending || (asks && (licence.isPending || billingPending)))
    return <PageShell title={LICENSE_TITLE}>{null}</PageShell>;
  const moreTime =
    user && licence.data?.canRequestMoreTime ? (
      <MoreTimeRow action="Ask for more time" now={now} personId={user.id} />
    ) : null;
  // A license with a billing state: what it says stands in place of a key's end, which it has none of.
  const plan = billing && withTrialKey(billing, licence.data);
  const status = billingStatus(plan);
  if (asks && user && plan?.canPay && status !== "none") {
    const trial = status === "trial";
    const over = trial && trialOver(plan, now);
    return (
      <PageShell description={PLAN_LICENSE_SENTENCE} title={LICENSE_TITLE}>
        <PlanRows
          billing={plan}
          moreTime={moreTime}
          now={now}
          status={status}
        />
        {plan.connected && !plan.offered ? null : (
          // A running trial's terms approve its connection; anything else is approved by an admin.
          <NewKeySteps
            afterCard={over}
            approves={!plan.connected && (!trial || over)}
            secondWay={!plan.connected && !paidByNewKey(plan, now)}
          />
        )}
      </PageShell>
    );
  }
  if (asks && licence.error)
    return (
      <PageShell description={LICENSE_SENTENCE} title={LICENSE_TITLE}>
        <p className="text-destructive text-sm" role="alert">
          {loadFailure(
            licence.error,
            "Couldn't load your license. Try again in a moment.",
          )}
        </p>
      </PageShell>
    );
  const standing = asks ? licenceStanding(licence.data, now) : null;
  if (!standing || !user)
    return (
      <PageShell title={LICENSE_TITLE}>
        <PageEmpty icon={IconKey} title="Not available here">
          Only an OpenBot your company runs on a license of its own has one to
          show.
        </PageEmpty>
      </PageShell>
    );

  const rows: { title: string; description?: ReactNode; value: ReactNode }[] = [
    { title: "License", value: KIND_WORDS[standing.kind] },
    ...(standing.renews
      ? [
          {
            title: "Renewal",
            description: `${RENEWS} ${NOTHING_NEEDED}`,
            value: "Automatic",
          },
        ]
      : []),
    {
      title: endLabel(standing),
      description: standing.ended ? (
        <WhenEnded kind={standing.kind} />
      ) : standing.renews ? (
        NEXT_KEY
      ) : standing.kind === "paid" ? (
        `${daysLeftText(standing)}. ${PLAN_MAY_RUN_LONGER} Put in a new key before then, with the steps below.`
      ) : (
        daysLeftText(standing)
      ),
      value: endDay(standing.endsAt),
    },
  ];

  return (
    <PageShell
      description={
        standing.kind === "paid" ? PAID_LICENSE_SENTENCE : LICENSE_SENTENCE
      }
      title={LICENSE_TITLE}
    >
      <PageRows>
        {rows.map((row, index) => (
          <div key={row.title}>
            {index === 0 ? null : <Separator />}
            <Item size="sm">
              <ItemContent>
                <ItemTitle>{row.title}</ItemTitle>
                {row.description ? (
                  <ItemDescription className="line-clamp-none">
                    {row.description}
                  </ItemDescription>
                ) : null}
              </ItemContent>
              <ItemActions>
                <span className="text-muted-foreground text-sm">
                  {row.value}
                </span>
              </ItemActions>
            </Item>
          </div>
        ))}
        {moreTime}
      </PageRows>
      {standing.kind === "evaluation" ? null : (
        <NewKeySteps ended={standing.ended} />
      )}
    </PageShell>
  );
}

/**
 * The guide's three steps for a new key: get it, put it in, upgrade. Once the license has ended the
 * command has no key to give until there is more time on it, so the first step says who to write to.
 * On the monthly plan the key comes after the card, and the connection it makes is approved once: the
 * second way there, for an OpenBot that Connect on Managed updates doesn't work on.
 */
function NewKeySteps({
  ended = false,
  afterCard = false,
  approves = false,
  secondWay = false,
}: {
  ended?: boolean;
  /** An ended trial of the monthly plan: its new key is there once a card is. */
  afterCard?: boolean;
  /** An admin approves the connection the new key makes, as the last step. */
  approves?: boolean;
  /** Connecting comes first, and brings the license by itself. */
  secondWay?: boolean;
}) {
  return (
    <PageSection
      description={
        secondWay
          ? "Connect managed updates first, and your license arrives by itself. If this OpenBot can't connect, whoever installed it puts in a new key with these steps."
          : "When OpenBot is connected under Managed updates, a renewed license arrives by itself. Otherwise, whoever installed OpenBot puts the new key in."
      }
      title="Put in a new key"
    >
      <PageCard className="mt-2">
        <ol className="flex flex-col gap-6">
          <Step number={1} title="Get the key">
            {afterCard ? (
              <p>
                Add a card first. Then create a new key on{" "}
                <Outside href={KEY_PAGE_URL}>your OpenBot license page</Outside>{" "}
                and copy it: it's shown once.
              </p>
            ) : (
              <GetTheKey ended={ended} />
            )}
          </Step>
          <Step number={2} title="Put it in your secrets file">
            <p>
              Replace <InlineCode>licenseToken</InlineCode> in{" "}
              <InlineCode>~/openbot-secrets.yaml</InlineCode>. It takes only the
              key, the part after{" "}
              <InlineCode>COPILOTKIT_LICENSE_TOKEN=</InlineCode>.
            </p>
          </Step>
          <Step number={3} title="Upgrade OpenBot">
            <p>
              Keep the version you run now, so only the key changes.{" "}
              <InlineCode>helm list -n openbot</InlineCode> shows it.
            </p>
            <Command label="Copy the upgrade command" text={UPGRADE_COMMAND} />
            <p>
              OpenBot restarts with the new key, and nothing is lost. This also
              works after the old key has ended. The last line restarts the
              backend too: until it restarts it stays on the old key, and some
              memory goes missing once that key has ended.
            </p>
            <p>
              Is your backend installed separately? Leave out the{" "}
              <InlineCode>&amp;&amp;</InlineCode> and the last line, give the
              backend the new key and restart it.
            </p>
            <p>
              Does OpenBot by CopilotKit run your upgrades? Put the new key in
              the Secret that holds your values instead of running the upgrade.
              Once OpenBot has restarted, run the last line.
            </p>
          </Step>
          {approves ? (
            <Step number={4} title="Approve the connection">
              <p>
                Go to Admin, then{" "}
                <Link
                  className="underline underline-offset-2"
                  to={MANAGEMENT_PATH}
                >
                  Managed updates
                </Link>
                , and approve the code. An admin of the organization your
                license belongs to does this once.
              </p>
            </Step>
          ) : null}
        </ol>
        <p className="mt-6 text-muted-foreground text-sm">
          The install guide has{" "}
          <Outside href={KEY_GUIDE_URL}>these steps in full</Outside>.
        </p>
      </PageCard>
    </PageSection>
  );
}

/** The key from the command, or from a browser where a company's network blocks it. */
function GetTheKey({ ended }: { ended: boolean }) {
  return (
    <>
      {ended ? (
        <p>
          <ForANewKey />
        </p>
      ) : null}
      <p>
        {ended
          ? "Already have more time or a new plan? Run this on a computer signed in to the account your license is under, or use the key you were sent."
          : "Run this on a computer signed in to the account your license is under, or use the key you were sent."}
      </p>
      <Command label="Copy the key command" text={KEY_COMMAND} />
      <p>
        Not signed in? Run <InlineCode>{SIGN_IN_COMMAND}</InlineCode> first. If
        your terminal can't connect, copy the key from{" "}
        <Outside href={KEY_PAGE_URL}>the license key page</Outside> in your
        browser.
      </p>
    </>
  );
}

function Step({
  number,
  title,
  children,
}: {
  number: number;
  title: string;
  children: ReactNode;
}) {
  return (
    <li className="flex flex-col gap-2 text-muted-foreground text-sm">
      <h3 className="font-medium text-foreground">
        {number}. {title}
      </h3>
      {children}
    </li>
  );
}

function Command({ label, text }: { label: string; text: string }) {
  return (
    <div className="flex items-start gap-3">
      <pre className="min-w-0 flex-1 whitespace-pre-wrap break-words rounded-md bg-muted px-3 py-2 font-mono text-foreground text-xs leading-relaxed">
        {text}
      </pre>
      <CopyButton label={label} text={text} />
    </div>
  );
}

function Outside({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      className="underline underline-offset-2"
      href={href}
      rel="noreferrer"
      target="_blank"
    >
      {children}
    </a>
  );
}

function InlineCode({ children }: { children: ReactNode }) {
  return (
    <code className="break-words font-mono text-foreground text-xs">
      {children}
    </code>
  );
}
