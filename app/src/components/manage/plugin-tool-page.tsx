import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { IconBolt, IconPlugOff, IconTool } from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import {
  BotRows,
  switchedOn,
  useBotCalled,
} from "@/components/manage/bot-switch-rows";
import { ToolKindLabel } from "@/components/manage/app-tool-rows";
import { PagedBots } from "@/components/manage/paged-bots";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { useBotListScope } from "@/lib/agents/list-scope";
import type { AgentProfile } from "@/lib/agents/queries";
import { appSetupQueryOptions, appsQueryOptions } from "@/lib/apps/queries";
import { ALWAYS_ON_APP } from "@/lib/connections/rows";
import { type Failure, failureSaid, loadFailure } from "@/lib/load-failure";
import { useManagePaths } from "@/lib/manage-paths";
import { setPluginGrantMutationOptions } from "@/lib/plugins/mutations";
import { toolKind } from "@/lib/plugins/tool-kind";
import { listedToolName } from "@/lib/plugins/tool-words";

/** Said under a connected Bot that holds the tool and has no key: see `mayNeedKey`. */
export const KEY_FOR_OWN_CALLS =
  "If its agent calls OpenBot's tools itself, make a key in its Setup.";

/**
 * One tool, and which Bots hold it.
 *
 * Its own screen because a grant is a per-Bot decision and there is no upper bound on Bots. The
 * connector page used to draw a chip for every Bot inside every tool row: at three Bots and eight
 * tools that is twenty-four controls stacked in a list, wrapping onto second and third lines, where
 * the thing being decided — does THIS Bot get THIS tool — was the least legible part of it. Here each
 * Bot is one row with one switch, which is the same decision with nothing competing for it.
 *
 * Its routes use `$key_`, which opts them out of nesting under the connector page, so that page stays
 * a page rather than becoming a layout with an outlet.
 */
export function PluginToolPage({
  pluginKey: key,
  toolName,
}: {
  pluginKey: string;
  toolName: string;
}) {
  // Routines is every Bot's, in every edition: there is no switch to take it from one.
  const alwaysOn = key === ALWAYS_ON_APP;
  const paths = useManagePaths();
  const queryClient = useQueryClient();
  const plugins = useQuery(appsQueryOptions());
  const setup = useQuery(appSetupQueryOptions());
  // Under Admin, every Bot in the organization (lib/agents/list-scope.tsx), a page at a time.
  const scope = useBotListScope();
  /*
   * Whether to add that a Bot's agent needs a key, for the one case where it might.
   *
   * A KEY IS NOT WHAT LETS A BOT CALL A TOOL. OpenBot offers a granted tool to every Bot in the
   * run's AG-UI `tools`, and a Bot at an address hands the call back for OpenBot to run, through the
   * grant, the boundaries and the audit trail, with no key. This row used to say "Every call is
   * refused" for any Bot without one, beside a connected Bot that had just used the tool.
   *
   * The key is for an agent that calls OpenBot's tools itself, at its own door. Only a Bot at an
   * address can be one, and only when it has neither its own key nor the shared one, so the row
   * mentions the key there and nowhere else. A Bot OpenBot runs is handed its key on every run.
   */
  const sharedCallback = setup.data?.botsMayCallBack === true;
  const mayNeedKey = (agent: AgentProfile) =>
    !sharedCallback &&
    Boolean(agent.endpoint) &&
    agent.builtIn !== true &&
    agent.keyFromOpenBot !== true &&
    agent.hasCallbackToken !== true;
  // The error itself, not its words, so a hold is drawn calmly (lib/load-failure.tsx).
  const [error, setError] = useState<Failure | null>(null);
  const called = useBotCalled();

  const setGrant = useMutation({
    ...setPluginGrantMutationOptions(queryClient),
    onError: (thrown: Error) => setError(thrown),
  });

  const server = plugins.data?.find((row) => row.id === key);
  const tool = server?.tools.find((row) => row.name === toolName);
  /*
   * The tool in words, as every list of tools names it (`listedToolName`): the page's title read
   * `GITHUB_ACTIONS_DOWNLOAD_STEP_LOGS_FOR_WORKFLOW_RUN_JOB`. The stored name is a row of its own.
   */
  const named = listedToolName(key, tool ?? { name: toolName });

  const back = {
    label: server?.title ?? "Connector",
    linkProps: paths.plugin(key),
  };

  /* Nothing rather than a placeholder, so no sentence asserts anything while the fetch is open. */
  if (plugins.isPending) {
    return <PageShell title="Tool">{null}</PageShell>;
  }

  /*
   * A plugin list that could not be read is said as that, not as a connector that is not enabled:
   * `isPending` goes false on a failed fetch too, and the sentence below is a claim about this
   * deployment that a request that never came back is no evidence for. The per-Bot grant screen
   * keeps the same guard.
   */
  if (!plugins.data) {
    return (
      <PageShell backButton={back} title={named}>
        <p className="mt-12 text-destructive text-sm" role="alert">
          {loadFailure(
            plugins.error,
            "Couldn't load connectors. Try again in a moment.",
          )}
        </p>
      </PageShell>
    );
  }

  if (!tool) {
    return (
      <PageShell
        backButton={back}
        description="This connector has no tool with that name."
        title={named}
      >
        {/*
         * Says which of the two it is. A tool disappears from this list when the vendor stops
         * offering it, and that reads very differently from a mistyped address.
         */}
        <PageEmpty
          icon={server ? IconTool : IconPlugOff}
          title={server ? "Tool not found" : "This connector is off"}
        >
          {server
            ? "It may have been removed since the tool list was last refreshed."
            : "Turn it on to see its tools."}
        </PageEmpty>
      </PageShell>
    );
  }

  return (
    <PageShell
      backButton={back}
      description={tool.description || "This tool has no description."}
      title={named}
    >
      {error ? (
        <p className="text-destructive text-sm" role="alert">
          {failureSaid(error)}
        </p>
      ) : null}

      <PageSection
        description={
          toolKind(tool) === "delete"
            ? "The connector says this tool can delete or destroy something. Boundaries about writes apply to it."
            : toolKind(tool) === "write"
              ? "This tool changes something at the vendor. Boundaries about writes apply to it."
              : "This tool only reads. Boundaries about writes don't apply to it."
        }
        title="What it does"
      >
        <PageRows>
          {/*
           * Read-only, and the layout skill's third row kind is right here: there is one of it, it is
           * the fact the section exists to state, and nothing about it is switchable. The effect
           * comes from the vendor's own classification, not from the tool's name.
           */}
          <Item size="sm">
            <ItemContent>
              <ItemTitle>Effect</ItemTitle>
              <ItemDescription>
                Set by the connector, not the tool's name. Anything unknown
                counts as a write.
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <ToolKindLabel tool={tool} />
            </ItemActions>
          </Item>
          <Separator />
          {/*
           * The name the app gives it, for an admin who meets it in the app's own documentation or
           * in an export. Only here: every list names the tool in words.
           */}
          <Item size="sm">
            <ItemContent>
              <ItemTitle>Name in {back.label}</ItemTitle>
              <ItemDescription className="font-mono text-xs [overflow-wrap:anywhere]">
                {tool.name}
              </ItemDescription>
            </ItemContent>
          </Item>
        </PageRows>
      </PageSection>

      <PageSection
        description="A Bot can call this tool only while its switch is on. Turning it off applies from the next call."
        title="Bots"
      >
        {/*
         * A page at a time, by name, with a search that asks the server, and anybody hidden from
         * this person's list who holds this tool first (`PagedBots`, `grantRoster`). A list that
         * couldn't be read says so; it is not a list of none.
         */}
        <PagedBots
          empty={
            <PageEmpty icon={IconBolt} title="No Bots yet">
              Create one to give it this tool.
            </PageEmpty>
          }
          holders={tool.grantedTo}
          scope={scope}
        >
          {({ bots, more }) => (
            /*
             * A row per Bot saying whose it is, each person's copy of one Bot gathered under one
             * row (`BotRows`): under Admin this is every Bot in the organization, and a list of
             * names alone drew "General Assistant" once per person.
             */
            <BotRows
              bots={bots}
              copies={(group, partial) =>
                alwaysOn
                  ? null
                  : switchedOn(
                      group,
                      (bot) => tool.grantedTo.includes(bot.id),
                      partial,
                    )
              }
              more={more}
              row={(bot) => {
                const held = tool.grantedTo.includes(bot.id);
                return {
                  note: `${bot.hidden ? "Hidden from your roster. " : ""}${
                    held
                      ? `Can call this tool. Every call is still checked against boundaries and logged in ${paths.auditLabel}.${
                          mayNeedKey(bot) ? ` ${KEY_FOR_OWN_CALLS}` : ""
                        }`
                      : "Can't call this tool. The Bot never sees it."
                  }`,
                  /*
                   * Binary and immediate, which is what a Switch is for: it takes effect when switched
                   * and there is no save. Disabled only while its own write is in flight, so switching
                   * one Bot does not freeze the rest of the list.
                   */
                  action: alwaysOn ? (
                    // Refused one Bot at a time by the server: Routines is every Bot's.
                    <span className="text-muted-foreground text-xs">
                      Always on
                    </span>
                  ) : (
                    <Switch
                      aria-label={`Let ${called(bot)} call ${named}`}
                      checked={held}
                      disabled={
                        setGrant.isPending &&
                        setGrant.variables?.agentId === bot.id
                      }
                      onCheckedChange={(next) => {
                        setError(null);
                        setGrant.mutate({
                          agentId: bot.id,
                          granted: next,
                          kind: "mcp",
                          ref: tool.ref,
                        });
                      }}
                    />
                  ),
                };
              }}
            />
          )}
        </PagedBots>
      </PageSection>
    </PageShell>
  );
}
