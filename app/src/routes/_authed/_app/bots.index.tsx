import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { BotRoster, ROSTER_SECTIONS } from "@/components/bots/bot-roster";
import { BotsNavigation } from "@/components/bots/bots-navigation";
import { PageNewBotSheet } from "@/components/bots/page-new-bot-sheet";
import { IconChevronRight } from "@/components/icons";
import { ShellAccountMenu } from "@/components/layout/native-shell-account";
import { ShellBots } from "@/components/layout/native-shell-panels";
import {
  PageAddButton,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { botsPageSearch } from "@/lib/agents/form";
import { botPagesQueryOptions } from "@/lib/agents/queries";
import { botAttentionQueryOptions } from "@/lib/bot-lifecycle/queries";
import {
  deploymentCapabilitiesQueryOptions,
  useOffersMemory,
} from "@/lib/deployment/queries";
import { nativeShell } from "@/lib/native-shell/shell";
import { currentOrganizationId } from "@/lib/organizations/current";
import {
  organizationHasOthersQueryOptions,
  useOrganizationAudience,
} from "@/lib/organizations/queries";
import { loadFirstScreen } from "@/lib/route-data";

/**
 * Creating a Bot is a search-parameter state, so the roster stays mounted and Back closes it. A link
 * with an agent's address opens it to connect that agent (`botsPageSearch`).
 */
export const Route = createFileRoute("/_authed/_app/bots/")({
  validateSearch: botsPageSearch,
  loader: async ({ context }) => {
    // A router built without the app's context, as some tests build, has nothing to warm.
    if (!context.queryClient) return;
    /*
     * The description says whether anybody else is in the organization, which the page asks only in
     * the team edition (`useOrganizationAudience`); `ensureQueryData` ignores that condition, so the
     * edition is read first.
     */
    const capabilities = await context.queryClient
      .ensureQueryData(deploymentCapabilitiesQueryOptions())
      .catch(() => undefined);
    const organization = currentOrganizationId();
    await loadFirstScreen(context.queryClient, [
      deploymentCapabilitiesQueryOptions(),
      // The first page of each section the roster draws (components/bots/bot-roster.tsx).
      botPagesQueryOptions(ROSTER_SECTIONS.pinned),
      botPagesQueryOptions(ROSTER_SECTIONS.yours),
      botPagesQueryOptions(ROSTER_SECTIONS.shared),
      botPagesQueryOptions(ROSTER_SECTIONS.included),
      botPagesQueryOptions({ hidden: true }),
      botAttentionQueryOptions(),
      ...(capabilities?.edition === "team" && organization !== undefined
        ? [organizationHasOthersQueryOptions(organization)]
        : []),
    ]);
  },
  component: BotsRoute,
});

/**
 * In the phone app's native shell, the Bots tab, which is the sidebar's Bots panel itself
 * (`ShellBots`); in a browser and OpenBot Desktop, the page below.
 */
function BotsRoute() {
  return nativeShell() ? <ShellBotsRoute /> : <BotsPage />;
}

function ShellBotsRoute() {
  const { new: creating } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <ShellBots
      creating={creating === true}
      // As the page below does, so the sheet closes first and Back from the new Bot lands here.
      onClose={(replace) => void navigate({ replace, search: {} })}
    />
  );
}

function BotsPage() {
  const { new: creating, agentAddress } = Route.useSearch();
  const navigate = Route.useNavigate();
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  // The only member of their organization has nobody to share a Bot with them.
  const alone = useOrganizationAudience().alone === true;
  return (
    <PageShell
      action={
        <div className="flex items-center gap-2">
          <PageAddButton link={{ search: { new: true }, to: "/bots" }}>
            New Bot
          </PageAddButton>
          {/* Only inside the phone app's native shell, which has no sidebar. */}
          <ShellAccountMenu />
        </div>
      }
      description={
        personal || alone
          ? "Your Bots for everyday work."
          : "Manage your Bots and access those shared with you."
      }
      title="Bots"
    >
      <BotsNavigation templates={false} />
      <BotRoster />
      <WhatYourBotsLearn />
      <PageNewBotSheet
        agentAddress={agentAddress}
        onClose={(replace) => void navigate({ replace, search: {} })}
        open={creating === true || agentAddress !== undefined}
      />
    </PageShell>
  );
}

/**
 * Learns, the pair of Memory and Skills, beneath the Bots themselves: what every Bot knows about you
 * and how to do things. Both have their own page in the main menu. No Memory row where OpenBot doesn't
 * offer memory (see `offersMemory`).
 */
function WhatYourBotsLearn() {
  const memory = useOffersMemory();
  return (
    <PageSection title="What your Bots learn">
      <PageRows>
        {memory ? (
          <>
            <Item render={<Link to="/memory" />} size="sm">
              <ItemContent>
                <ItemTitle>Memory</ItemTitle>
                <ItemDescription>
                  Your Bots remember facts about you and your work here.
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
              </ItemActions>
            </Item>
            <Separator />
          </>
        ) : null}
        <Item render={<Link to="/skills" />} size="sm">
          <ItemContent>
            <ItemTitle>Skills</ItemTitle>
            <ItemDescription>
              Step-by-step instructions you wrote, taught or your Bots learned.
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
          </ItemActions>
        </Item>
      </PageRows>
    </PageSection>
  );
}
