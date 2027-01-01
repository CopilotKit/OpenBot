import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { IconChevronRight, IconDownload } from "@/components/icons";
import { PageRows, PageSection } from "@/components/layout/page-parts";
import { PageShell } from "@/components/layout/page-shell";
import { MemoryList, RememberFact } from "@/components/memory/memories";
import { ByBotSection } from "@/components/settings/by-bot-section";
import { CommandRow } from "@/components/settings/command-row";
import { Separator } from "@/components/ui/separator";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { deploymentOffersMemory } from "@/lib/deployment/queries";
import {
  botOwnFacts,
  memoriesQueryOptions,
  memoryPagesQueryOptions,
  memorySourcesQueryOptions,
} from "@/lib/memory";
import { useRedesignDrawn } from "@/lib/redesign-drawn";
import { loadFirstScreen } from "@/lib/route-data";

/**
 * Memory: what your Bots remember about you, and facts you add for all of them. The every-Bot page
 * of Memory, in the main menu beside Bots; which apps one Bot learns from is on that Bot's Memory
 * page.
 */
export const Route = createFileRoute("/_authed/_app/memory")({
  // The personal edition has no memory (see `offersMemory`), so its Bots page is where this goes.
  // `/settings/memory` and `/capabilities/memory` forward here and land there too.
  beforeLoad: async ({ context }) => {
    if (!(await deploymentOffersMemory(context.queryClient))) {
      throw redirect({ to: "/bots", replace: true });
    }
  },
  loader: ({ context }) =>
    // The list's first page, not all of it: the rest is read as the person scrolls.
    loadFirstScreen(context.queryClient, [
      memoryPagesQueryOptions(),
      agentListQueryOptions(),
      memorySourcesQueryOptions(),
    ]),
  component: MemoryPage,
  // The new design draws Memory in Settings, under Every Bot.
  staticData: { settings: "every-bot" },
});

function MemoryPage() {
  const drawn = useRedesignDrawn();
  const memories = useQuery({ ...memoriesQueryOptions(), enabled: drawn }).data;
  /*
   * The new design: the facts every Bot shares, with the two ways to add to them as rows under the
   * list (Add fact, the same form as today's button; Import facts, today's import page), then each
   * Bot with the facts of its own, opening that Bot's Memory page.
   */
  if (drawn)
    return (
      <PageShell
        className="@container"
        description="These facts are available to every Bot."
        title="Memory"
      >
        <MemoryList
          after={
            <PageRows>
              <RememberFact variant="row" />
              <Separator />
              <CommandRow
                icon={IconDownload}
                link={{ to: "/memory/import" }}
                row="import-facts"
              >
                Import facts
              </CommandRow>
            </PageRows>
          }
        />
        <ByBotSection
          count={(bot) =>
            memories === undefined
              ? undefined
              : botOwnFacts(memories, bot.id).length
          }
          link={(bot) => ({
            to: "/bots/$agentId/memory",
            params: { agentId: bot.id },
          })}
          noun="fact"
        />
      </PageShell>
    );
  return (
    <PageShell
      action={<RememberFact />}
      className="@container"
      description="Your Bots remember facts about you and use them in every conversation."
      learnMore="Facts you add, or ask a Bot to remember, reach all your Bots. A fact a Bot notices by itself stays with that Bot, and you can confirm or forget it here."
      title="Memory"
    >
      <BringFromAnotherAssistant />
      <MemoryList />
    </PageShell>
  );
}

/**
 * The way to another assistant's memory, brought here by asking it, as Claude's and Gemini's own
 * imports do: a row that opens a screen of its own.
 */
function BringFromAnotherAssistant() {
  return (
    <PageSection>
      <PageRows>
        <Item render={<Link to="/memory/import" />} size="sm">
          <ItemContent>
            <ItemTitle>Bring memory from another assistant</ItemTitle>
            <ItemDescription>
              Ask ChatGPT, Claude, Gemini or Grok what it knows about you.
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <IconChevronRight className="size-4 text-muted-foreground" />
          </ItemActions>
        </Item>
      </PageRows>
    </PageSection>
  );
}
