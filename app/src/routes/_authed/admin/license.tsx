import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { CopyButton } from "@/components/copy-button";
import { IconKey } from "@/components/icons";
import {
  PageCard,
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { AskForMoreTimeDialog } from "@/components/licence/ask-for-more-time";
import { ForANewKey, WhenEnded } from "@/components/licence/when-ended";
import { Button } from "@/components/ui/button";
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
import {
  asksForLicence,
  licenceQueryOptions,
  licenceStanding,
} from "@/lib/licence/queries";
import { didToday, markToday } from "@/lib/licence/today";
import {
  daysLeftText,
  endDay,
  endLabel,
  KIND_WORDS,
  LICENSE_SENTENCE,
  LICENSE_TITLE,
  NEXT_KEY,
  NOTHING_NEEDED,
  PAID_LICENSE_SENTENCE,
  PLAN_MAY_RUN_LONGER,
  RENEWS,
} from "@/lib/licence/words";
import { loadFailure } from "@/lib/load-failure";

export const Route = createFileRoute("/_authed/admin/license")({
  component: LicensePage,
});

/** The section of the guide a company installs OpenBot from whose steps these are, in full. */
const GUIDE_URL =
  "https://open.bot/resources/enterprise-agent-guide#when-the-trial-is-ending";
/** The same key from a browser, where a company's network blocks the command. */
const KEY_PAGE_URL =
  "https://dashboard.operations.copilotkit.ai/openbot/license";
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
  const now = useNow(60_000, Boolean(licence.data));
  const [asking, setAsking] = useState(false);

  if (capabilities.isPending || (asks && licence.isPending))
    return <PageShell title={LICENSE_TITLE}>{null}</PageShell>;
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

  const asked = didToday("asked", user.id, now);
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
        {licence.data?.canRequestMoreTime ? (
          <div>
            <Separator />
            <Item size="sm">
              <ItemContent>
                <ItemTitle>Need longer?</ItemTitle>
                <ItemDescription className="line-clamp-none">
                  {asked ? (
                    <span role="status">
                      You asked today. OpenBot by CopilotKit will answer you by
                      email.
                    </span>
                  ) : (
                    "Ask OpenBot by CopilotKit, which answers you by email."
                  )}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <Button
                  onClick={() => setAsking(true)}
                  size="sm"
                  variant="outline"
                >
                  Ask for more time
                </Button>
              </ItemActions>
            </Item>
          </div>
        ) : null}
      </PageRows>
      {standing.kind === "evaluation" ? null : (
        <NewKeySteps ended={standing.ended} />
      )}
      <AskForMoreTimeDialog
        onOpenChange={setAsking}
        onSent={() => markToday("asked", user.id, Date.now())}
        open={asking}
      />
    </PageShell>
  );
}

/**
 * The guide's three steps for a new key: get it, put it in, upgrade. Once the license has ended the
 * command has no key to give until there is more time on it, so the first step says who to write to.
 */
function NewKeySteps({ ended }: { ended: boolean }) {
  return (
    <PageSection
      description="When OpenBot is connected under Managed updates, a renewed license arrives by itself. Otherwise, whoever installed OpenBot puts the new key in."
      title="Put in a new key"
    >
      <PageCard className="mt-2">
        <ol className="flex flex-col gap-6">
          <Step number={1} title="Get the key">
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
              Not signed in? Run <InlineCode>{SIGN_IN_COMMAND}</InlineCode>{" "}
              first. If your terminal can't connect, copy the key from{" "}
              <Outside href={KEY_PAGE_URL}>the license key page</Outside> in
              your browser.
            </p>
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
        </ol>
        <p className="mt-6 text-muted-foreground text-sm">
          The install guide has{" "}
          <Outside href={GUIDE_URL}>these steps in full</Outside>.
        </p>
      </PageCard>
    </PageSection>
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
