import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as React from "react";
import { useState } from "react";
import {
  IconBolt,
  IconListDetails,
  IconPlugOff,
  IconSearch,
  IconTool,
} from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { DescribeGrants } from "@/components/manage/describe-grants";
import {
  SharedApprovalFields,
  sharedSectionSentence,
} from "@/components/plugins/shared-approval-fields";
import { SkippedToolsNotice } from "@/components/plugins/skipped-tools-notice";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { SearchInput } from "@/components/ui/search-input";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { useBotListScope } from "@/lib/agents/list-scope";
import { whoseSentence } from "@/lib/agents/owners";
import { botsByIdQueryOptions } from "@/lib/agents/queries";
import { appsQueryOptions, catalogueQueryOptions } from "@/lib/apps/queries";
import { NARROWEST_SHARED_APPROVAL, sendWhenLoaded } from "@/lib/audience";
import { ALWAYS_ON_APP } from "@/lib/connections/rows";
import {
  type Failure,
  failureOf,
  failureSaid,
  loadFailure,
} from "@/lib/load-failure";
import { useManagePaths } from "@/lib/manage-paths";
import {
  grantPlugin,
  invalidatePlugins,
  setPluginGrantMutationOptions,
} from "@/lib/plugins/mutations";
import type { PluginTool } from "@/lib/plugins/queries";
import {
  approvalNamesNobody,
  botSharedAppsQueryOptions,
  type SharedUseApproval,
  sharedUseKeys,
} from "@/lib/plugins/shared-use";
import {
  byToolMatch,
  toolInWords,
  toolMatches,
} from "@/lib/plugins/tool-words";
import { toolsListError } from "@/lib/plugins/tools-error";

/**
 * One Bot and one app: every action the app offers, and which of them this Bot holds.
 *
 * The sibling screen — `PluginToolPage` — answers the same question from the other end, one
 * action and every Bot, and that is the right shape when somebody is thinking about an action. It
 * is the wrong shape for setting a Bot up against an app that offers a hundred and sixty-seven of
 * them: that is one visit per action, and the decision being made ("what can this Bot do in Slack")
 * is never on screen at once.
 *
 * So the list is searchable and split by what a boundary sees. A read and a write are not the same
 * decision, and an app's actions arrive interleaved by name, which puts `delete_channel` two rows
 * under `list_channels` with nothing between them but a word.
 *
 * Its routes use `$key_`, which opts them out of nesting under the connector page, so that page stays
 * a page rather than becoming a layout with an outlet.
 */

/**
 * The refs the bulk action would grant: every action that only reads.
 *
 * Exported as a function so the promise the button makes is assertable without a DOM, a router or
 * a query client — see `tests/bot-app-grants.test.tsx`. The button says "read-only" and states a
 * resulting count before it acts, and both of those are only true if this is exactly the reads.
 *
 * A destructive action can never appear here. `destructive` sits beside `effect` rather than inside
 * it, and the effect a destructive action carries is `write` — anything not positively known to be
 * a read is one — so filtering on the effect alone already excludes it.
 *
 * Every action, not the ones a search happens to be showing. The button names every read-only
 * action and that is what it grants; narrowing it to the filtered rows would make the sentence
 * beside it quietly wrong.
 */
export function readOnlyRefs(tools: PluginTool[]): string[] {
  return tools.filter((tool) => tool.effect === "read").map((tool) => tool.ref);
}

export function PluginBotPage({
  pluginKey: key,
  agentId,
}: {
  pluginKey: string;
  agentId: string;
}) {
  // Routines is every Bot's, in every edition: there is no switch to take it from one.
  const alwaysOn = key === ALWAYS_ON_APP;
  const paths = useManagePaths();
  const queryClient = useQueryClient();
  const plugins = useQuery(appsQueryOptions());
  const catalogue = useQuery(catalogueQueryOptions());
  // Under Admin, every Bot in the organization (lib/agents/list-scope.tsx).
  const scope = useBotListScope();
  /*
   * This one Bot, by id, with its owner: not every Bot in the organization, which under Admin is
   * tens of thousands. Hidden ones too: a hidden Bot is still a Bot, and still holds whatever it was
   * granted; the connector page links here for it (see `grantRoster`), and this page must not then
   * say there is no such Bot.
   */
  const found = useQuery(botsByIdQueryOptions([agentId], scope));
  // The error itself, not its words, so a hold is drawn calmly (lib/load-failure.tsx).
  const [error, setError] = useState<Failure | null>(null);
  /** What the list is narrowed to, over action names. Never over what is switched on. */
  const [search, setSearch] = useState("");
  /**
   * How far through the bulk grant we are, or null when none is running.
   *
   * A count rather than a boolean, for the reason the connector page's own batch records: this is
   * honestly N writes, each its own audit row, and a button that says only "Granting…" for the
   * length of forty of them gives an administrator no way to tell a slow batch from a stuck one.
   */
  const [granting, setGranting] = useState<{
    done: number;
    total: number;
  } | null>(null);

  const setGrant = useMutation({
    ...setPluginGrantMutationOptions(queryClient),
    onError: (thrown: Error) => setError(thrown),
  });

  const server = plugins.data?.find((row) => row.id === key);
  /*
   * Shared only once the server itself says so. `exposure` is fetched for exactly that case — it is
   * this Bot's whole shared-apps picture, and here it is read for one app's current approval, so a
   * switched-on action never asks twice for the same consent.
   */
  const shared = server?.accountMode === "shared";
  const exposure = useQuery({
    ...botSharedAppsQueryOptions(agentId),
    enabled: shared,
  });
  /*
   * The row whose switch a shared grant is waiting on, and the approval the dialog for it is
   * showing. Not scoped per-row because only one dialog is ever open at a time.
   */
  const [pendingGrant, setPendingGrant] = useState<{ ref: string } | null>(
    null,
  );
  const [approval, setApproval] = useState<SharedUseApproval>(
    NARROWEST_SHARED_APPROVAL,
  );
  const [grantingShared, setGrantingShared] = useState(false);
  const appTitle =
    catalogue.data?.find((item) => item.key === key)?.title ??
    server?.title ??
    key;
  const bot = found.data?.find((one) => one.id === agentId);

  const back = {
    label: appTitle,
    linkProps: paths.plugin(key),
  };

  /*
   * One write per grant, in list order, with one refetch at the end.
   *
   * Going through the single-grant mutation would invalidate every plugin query after each write
   * and await it, so forty reads would be forty round trips interleaved with forty refetches of a
   * list nobody can read while the button is still counting. A refusal stops the rest and says why;
   * the ones before it landed, so the screen is refreshed either way.
   */
  const grantEveryRead = async (refs: string[]) => {
    setError(null);
    setGranting({ done: 0, total: refs.length });
    let done = 0;
    try {
      for (const ref of refs) {
        await grantPlugin({ agentId, kind: "mcp", ref });
        done += 1;
        setGranting({ done, total: refs.length });
      }
    } catch (thrown) {
      setError(
        failureOf(
          thrown,
          "Couldn't give the app's tools to this Bot. Try again.",
        ),
      );
    } finally {
      await invalidatePlugins(queryClient);
      setGranting(null);
    }
  };

  /* Nothing rather than a placeholder, so no sentence asserts anything while a fetch is open. */
  if (plugins.isPending || found.isPending) {
    return <PageShell title="Bot">{null}</PageShell>;
  }

  /*
   * Gated on the plugin list having ARRIVED, not on `server` being missing — the same guard, for
   * the same reason, as the roster check below, and the two are meant to be read together.
   * `isPending` goes false on a failed fetch exactly as it does on a successful one, so `!server`
   * alone cannot tell "this deployment has not enabled that app" apart from "the plugin list could
   * not be read". Only the first is a fact about this deployment, and a request that never came
   * back is no evidence for it.
   */
  if (plugins.data && !server) {
    return (
      <PageShell
        backButton={{ label: paths.pluginsLabel, linkProps: paths.plugins() }}
        description="No connector with that name is turned on."
        title={appTitle}
      >
        <PageEmpty icon={IconPlugOff} title="This connector is off">
          Nothing to give a Bot here.
        </PageEmpty>
      </PageShell>
    );
  }

  /*
   * Which leaves the other one: no server because the read itself failed. Nothing on this screen
   * survives that — the app's title, its actions and this Bot's grants are all that one response —
   * so it says the read failed and draws nothing else. Not the sentence above, which would be a
   * claim; and not the list either, because a page of switches built from no actions reads as a
   * Bot that holds none. Follows `admin/components/$name`, which states a failed read the same way.
   */
  if (!server) {
    return (
      <PageShell
        backButton={{ label: paths.pluginsLabel, linkProps: paths.plugins() }}
        title={paths.pluginsLabel}
      >
        <p className="mt-12 text-destructive text-sm" role="alert">
          {loadFailure(
            plugins.error,
            "Couldn't load connectors. Try again in a moment.",
          )}
        </p>
      </PageShell>
    );
  }

  /*
   * Gated on the roster having ARRIVED, not on `bot` being missing — the same guard as the app
   * check above, over the other query.
   *
   * `isPending` goes false on a failed fetch exactly as it does on a successful one, so `!bot`
   * alone cannot tell "this deployment has no such Bot" apart from "the roster could not be read"
   * — and the first of those is a claim, made about a Bot that may be perfectly real, on the
   * evidence of a request that never came back. See `tests/agent-roster-error.test.tsx`, which
   * exists for the same mistake on the two screens that shipped it. With no roster the grants
   * below are still the plugins query's own answer and still true; the name falls back to the id.
   */
  // Read shown and hidden alike, because a Bot absent from the visible list may simply be hidden.
  if (found.data && !bot) {
    return (
      <PageShell
        backButton={back}
        description="There is no Bot with that name."
        title="Not a Bot"
      >
        <PageEmpty icon={IconBolt} title="Bot not found">
          It may have been deleted after you opened this page.
        </PageEmpty>
      </PageShell>
    );
  }

  /*
   * From the row itself, found in either roster. Without one a roster is loading or failed (a Bot
   * missing from both is answered above), and on this Admin page the id is then the only name there
   * is, so it stands in. Screens a person reads go through `useBotNames`, which never shows an id.
   */
  const botName = bot?.name ?? agentId;
  const held = (tool: PluginTool) => tool.grantedTo.includes(agentId);

  /*
   * What the search is over: the action in the words its row shows, what it does, and its stored
   * name (`toolMatches`). An app of this size is not read top to bottom, and a field that searched
   * the vendor's whole description would answer a typed name with a screenful of rows that do not
   * carry it.
   */
  const needle = search.trim().toLowerCase();
  // In the order of the words each row shows ("Get IMAP settings" under G), not the stored names,
  // and while searching, those found by name first (`byToolMatch`).
  const matching = byToolMatch(
    key,
    (needle
      ? server.tools.filter((tool) => toolMatches(key, tool, needle))
      : server.tools
    )
      .map((tool) => ({ tool, label: toolInWords(key, tool).label }))
      .sort((a, b) => a.label.localeCompare(b.label))
      .map(({ tool }) => tool),
    needle,
  );
  const reads = matching.filter((tool) => tool.effect === "read");
  const writes = matching.filter((tool) => tool.effect === "write");

  /*
   * What the Bot would hold afterwards, counted over every tool rather than the filtered ones: the
   * button grants every read whatever the search is showing, and a count that moved while somebody
   * typed would be describing a different action than the one the button takes.
   */
  const everyRead = readOnlyRefs(server.tools);
  const ungranted = everyRead.filter(
    (ref) => !server.tools.some((tool) => tool.ref === ref && held(tool)),
  );
  const wouldHold = server.tools.filter(
    (tool) => held(tool) || tool.effect === "read",
  ).length;

  /*
   * The approval already standing for THIS app, read off the Bot's own exposure rather than off any
   * one tool — a grant is per-action but the account behind a Shared app is one account, approved or
   * not for the whole of it. `undefined` while `exposure` has not answered yet, which is exactly what
   * routes a switch flipped mid-load to the dialog: see the comment on `onCheckedChange` below.
   */
  const sharedApp = exposure.data?.apps.find((app) => app.serverId === key);
  /*
   * Whether the Bot holds an approval for this shared account, and the audience it needs, not read
   * yet: the switches and Save wait for them (lib/audience.ts). A switch flipped then asked with a
   * guess, everyone who can use the Bot, where the Bot may need only its owner, or need no asking.
   */
  const sharedLoading = shared && exposure.isPending;
  /** What the consent starts at: what the Bot's sharing needs, or its owner alone where unreadable. */
  const neededApproval = sharedApp?.needed ?? NARROWEST_SHARED_APPROVAL;

  /*
   * The confirm button on the shared-grant dialog: the one write a switched-on Switch is still
   * waiting for once somebody has set the audience they want. `grantPlugin` takes the approval
   * directly — this is the one request in the app allowed to set one, being an administrator's own
   * narrowing of it — and the dialog closes only once the grant is in and the page has refetched, so
   * it never reports done while the switch underneath it is still off.
   */
  const confirmSharedGrant = async () => {
    if (!pendingGrant) return;
    setError(null);
    setGrantingShared(true);
    try {
      await grantPlugin({
        agentId,
        kind: "mcp",
        ref: pendingGrant.ref,
        approval,
      });
      await invalidatePlugins(queryClient);
      await queryClient.invalidateQueries({
        queryKey: sharedUseKeys.bot(agentId),
      });
      setPendingGrant(null);
    } catch (thrown) {
      setError(
        failureOf(thrown, "Couldn't give the tool to this Bot. Try again."),
      );
    } finally {
      setGrantingShared(false);
    }
  };

  /** One card of switchable rows. Both sections are the same row, so they are the same code. */
  const rows = (tools: PluginTool[]) => (
    <PageRows>
      {tools.map((tool, index) => {
        // The action in words and what it does in one sentence, never its stored name.
        const { label, summary } = toolInWords(key, tool);
        return (
          <React.Fragment key={tool.ref}>
            <Item size="sm">
              <ItemContent>
                <ItemTitle>{label}</ItemTitle>
                {summary ? <ItemDescription>{summary}</ItemDescription> : null}
              </ItemContent>
              <ItemActions>
                {/*
                 * Drawn only for an action the vendor warns about, and nothing at all beside one it
                 * does not. `destructive` is false when the vendor made no claim, which is not a
                 * claim of safety — so an absence stays an absence here rather than becoming a green
                 * word that says more than anybody knows.
                 *
                 * The destructive colour rather than the warning colour this app's tool list gives writes: the
                 * heading over these rows already says they change things, and the one thing left to
                 * say about this row is that what it changes does not come back.
                 */}
                {tool.destructive ? (
                  <span className="text-destructive text-xs">
                    destroys things
                  </span>
                ) : null}
                {/*
                 * Binary and immediate, which is what a Switch is for: it takes effect when switched
                 * and there is no save. It is on for a grant that exists and off otherwise — nothing
                 * here is switched on by default, and nothing is proposed pre-switched. Disabled only
                 * while its own write is in flight, so switching one action does not freeze the list.
                 */}
                {alwaysOn ? (
                  // Refused one Bot at a time by the server: Routines is every Bot's.
                  <span className="text-muted-foreground text-xs">
                    Always on
                  </span>
                ) : (
                  <Switch
                    aria-label={`Let ${botName} call ${label}`}
                    checked={held(tool)}
                    {...sendWhenLoaded(
                      sharedLoading,
                      granting !== null ||
                        pendingGrant?.ref === tool.ref ||
                        (setGrant.isPending &&
                          setGrant.variables?.ref === tool.ref),
                    )}
                    onCheckedChange={(next) => {
                      setError(null);
                      /*
                       * A Shared app has one account behind every action on it, so switching one on is
                       * consent for what that account can do, not just for this row — and that consent
                       * is asked for once per app, not once per action. Already held for this app (an
                       * approval `exposure` already carries) takes the switch straight through below; not
                       * yet held stops here and asks first. Not flipped at all while `exposure` is
                       * still loading (`sharedLoading`); where it failed, it asks, starting narrowest.
                       */
                      if (next && shared && !sharedApp?.approval) {
                        setPendingGrant({ ref: tool.ref });
                        setApproval(neededApproval);
                        return;
                      }
                      setGrant.mutate({
                        agentId,
                        granted: next,
                        kind: "mcp",
                        ref: tool.ref,
                      });
                    }}
                  />
                )}
              </ItemActions>
            </Item>
            {index !== tools.length - 1 && <Separator />}
          </React.Fragment>
        );
      })}
    </PageRows>
  );

  return (
    <PageShell
      backButton={back}
      description={`${
        // Under Admin, this can be any one person's copy of a Bot: say whose (lib/agents/owners.ts).
        scope === "organization" && bot && whoseSentence(bot)
          ? `${whoseSentence(bot)} `
          : ""
      }Which ${appTitle} actions ${botName} can call. Turning one off applies from the next call.`}
      title={`${botName} and ${appTitle}`}
    >
      {error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {failureSaid(error)}
        </p>
      ) : null}

      <SkippedToolsNotice names={server.skippedTools ?? []} />

      {server.tools.length === 0 ? (
        <PageEmpty icon={IconTool} title="No actions listed">
          {toolsListError(server.lastError, {
            title: server.title,
            personal: false,
          })?.text ?? "Refresh its tools to check again."}
        </PageEmpty>
      ) : (
        <>
          {/*
           * The whole set in a sentence, above the switches that set it one action at a time. Not for
           * an app every Bot always has: there is nothing to choose.
           */}
          {alwaysOn ? null : (
            <DescribeGrants
              agentId={agentId}
              appKey={key}
              appTitle={appTitle}
              botName={botName}
              sharedLoading={sharedLoading}
              sharedNeeded={
                shared && !sharedApp?.approval ? neededApproval : null
              }
            />
          )}

          <SearchInput
            aria-label={`Search ${appTitle} actions`}
            className="mt-6"
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search actions"
            value={search}
          />

          {/*
           * The one bulk action on this screen, and the count comes first: it says what the Bot
           * would hold afterwards, before anybody presses anything, because the alternative is a
           * button whose result is only visible once it has happened forty times.
           *
           * Hidden when there is nothing left for it to do. A button promising a state the Bot is
           * already in can only be pressed to find that out.
           */}
          {ungranted.length > 0 ? (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
              <p className="text-muted-foreground text-xs">
                {`This Bot would then have ${wouldHold} ${
                  wouldHold === 1 ? "tool" : "tools"
                } from this connector.`}
              </p>
              <Button
                disabled={granting !== null}
                onClick={() => void grantEveryRead(ungranted)}
                size="sm"
                type="button"
                variant="outline"
              >
                {/* The one in flight, not the ones finished: a count starting at zero of forty reads as nothing happening. */}
                {granting
                  ? `Granting ${Math.min(granting.done + 1, granting.total)} of ${granting.total}…`
                  : "Turn on every read-only action"}
              </Button>
            </div>
          ) : null}

          <PageSection
            description={
              sharedSectionSentence("read", shared) ??
              "These only read. Boundaries about writes don't apply to them."
            }
            title="Reads"
          >
            {reads.length === 0 ? (
              <PageEmpty
                icon={needle ? IconSearch : IconListDetails}
                title={needle ? "No matches" : "No read-only actions"}
              >
                {needle
                  ? `Nothing that only reads matches "${search.trim()}".`
                  : `${appTitle} has no read-only actions.`}
              </PageEmpty>
            ) : (
              rows(reads)
            )}
          </PageSection>

          <PageSection
            description={
              sharedSectionSentence("write", shared) ??
              "These change something at the vendor. Boundaries about writes apply to them."
            }
            title="Changes things"
          >
            {writes.length === 0 ? (
              <PageEmpty
                icon={needle ? IconSearch : IconListDetails}
                title={needle ? "No matches" : "No actions that change things"}
              >
                {needle
                  ? `Nothing that changes things matches "${search.trim()}".`
                  : `${appTitle} has no actions that change things.`}
              </PageEmpty>
            ) : (
              rows(writes)
            )}
          </PageSection>

          {/*
           * Stacked over the switch it came from, same pattern as a Bot's delete confirmation in
           * `bot-profile/manage.tsx`: the consent a Shared app needs is its own moment, not a row that
           * happens to have grown a form. Closing without confirming — the backdrop, Escape, or
           * Cancel — leaves `pendingGrant` behind and the Switch stays exactly where it was; nothing
           * is granted until the confirm button below runs.
           */}
          <Dialog
            onOpenChange={(next) => !next && setPendingGrant(null)}
            open={pendingGrant !== null}
          >
            <DialogContent>
              <DialogHeader>
                <DialogTitle>
                  Let {botName} use the shared {appTitle} account?
                </DialogTitle>
              </DialogHeader>
              <DialogBody className="mt-4 overflow-y-auto">
                <SharedApprovalFields onChange={setApproval} value={approval} />
              </DialogBody>
              {/*
               * The same `error` the rest of the screen reports a refused write with, shown here too:
               * the dialog stays open on a refusal rather than closing over it, so whoever is looking
               * at the form that was refused is where the reason has to be.
               */}
              {error ? (
                <p className="mt-4 text-destructive text-sm" role="alert">
                  {failureSaid(error)}
                </p>
              ) : null}
              <DialogFooter className="mt-4">
                <Button
                  onClick={() => setPendingGrant(null)}
                  size="sm"
                  variant="outline"
                >
                  Cancel
                </Button>
                <Button
                  disabled={grantingShared || approvalNamesNobody(approval)}
                  onClick={() => void confirmSharedGrant()}
                  size="sm"
                >
                  {grantingShared ? "Allowing…" : "Allow"}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </>
      )}
    </PageShell>
  );
}
