import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { IconChevronRight, IconDeviceDesktop } from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import {
  setAgentSyncMutationOptions,
  syncAgentsNowMutationOptions,
} from "@/lib/agent-sync/mutations";
import {
  type AgentSync,
  type AgentSyncSource,
  agentSyncQueryOptions,
  agentSyncSummary,
} from "@/lib/agent-sync/queries";
import { desktopLacksCommand } from "@/lib/desktop/queries";
import { desktopShell } from "@/lib/desktop/shell";
import { loadFailure } from "@/lib/load-failure";
import { useOnePress } from "@/lib/one-press";
import { useRedesignDrawn } from "@/lib/redesign-drawn";
import { relativeTime } from "@/lib/relative-time";

/**
 * Settings → Computer's Coding agents row: which of Claude Code, Codex and Cursor are kept in step,
 * and a chevron to the screen that turns each on. Only inside OpenBot Desktop, which reads them;
 * an older desktop app that can't draws nothing.
 */
export function CodingAgentsSection() {
  const sync = useQuery(agentSyncQueryOptions());
  if (desktopShell() === null || sync.isError) return null;
  return (
    <PageSection title="Coding agents">
      <PageRows>
        <Item render={<Link to="/settings/computer/coding-agents" />} size="sm">
          <ItemContent>
            <ItemTitle>Claude Code, Codex and Cursor</ItemTitle>
            <ItemDescription>{agentSyncSummary(sync.data)}</ItemDescription>
          </ItemContent>
          <ItemActions>
            <IconChevronRight className="size-4 text-muted-foreground" />
          </ItemActions>
        </Item>
      </PageRows>
    </PageSection>
  );
}

/**
 * The Coding agents screen's sections: one per tool, with its switch and what it brings, then how
 * its last sync went. A tool not on this computer says so and can't be turned on. Nothing of a tool
 * is read before its switch is on: the switch is the person's yes, as in ChatGPT's own import.
 */
export function CodingAgentsSections() {
  const queryClient = useQueryClient();
  const sync = useQuery(agentSyncQueryOptions());
  const change = useMutation(setAgentSyncMutationOptions(queryClient));
  const now = useMutation(syncAgentsNowMutationOptions(queryClient));
  /*
   * Sync now pressed again before the button redraws is not sent. OpenBot Desktop runs every sync,
   * hourly or asked for, on its one schedule thread, so they never overlap, and a press while a sync
   * runs is taken up by that sync (desktop_agent_sync.rs).
   */
  const nowOnce = useOnePress();
  const drawn = useRedesignDrawn();
  if (desktopShell() === null)
    return (
      <PageEmpty title="Only in OpenBot Desktop">
        Open OpenBot Desktop on the computer you code on to bring your coding
        agents over.
      </PageEmpty>
    );
  if (sync.isError)
    return (
      <PageEmpty title="Update OpenBot Desktop">
        {desktopLacksCommand(sync.error)
          ? "This version of OpenBot Desktop can't do this. Update it to bring your coding agents over."
          : loadFailure(
              sync.error,
              "Couldn't read your coding agents. Try again in a moment.",
            )}
      </PageEmpty>
    );
  if (!sync.data) return null;
  const data = sync.data;
  const failed = change.error ?? now.error;
  return (
    <>
      {failed ? (
        <p className="text-page-danger text-sm" role="alert">
          {loadFailure(failed, "Couldn't change this setting. Try again.")}
        </p>
      ) : null}
      {data.sources.map((source) => (
        <SourceSection
          busy={change.isPending}
          data={data}
          key={source.id}
          onChange={(values) => change.mutate({ source: source.id, ...values })}
          onSyncNow={() =>
            nowOnce.press((done) => now.mutate(source.id, { onSettled: done }))
          }
          source={source}
          syncNowPending={now.isPending && now.variables === source.id}
        />
      ))}
      {drawn ? (
        <p className="text-13 text-muted-foreground" data-page-note="">
          Switching a source off stops future transfers. Previously imported
          items remain.
        </p>
      ) : null}
    </>
  );
}

function SourceSection({
  source,
  data,
  busy,
  onChange,
  onSyncNow,
  syncNowPending,
}: {
  source: AgentSyncSource;
  data: AgentSync;
  busy: boolean;
  onChange: (values: {
    on?: boolean;
    conversations?: boolean;
    setup?: boolean;
  }) => void;
  onSyncNow: () => void;
  syncNowPending: boolean;
}) {
  const drawn = useRedesignDrawn();
  // The design's row: a tool that isn't here says so and offers nothing to turn on.
  if (!source.found && drawn)
    return (
      <PageSection title={source.name}>
        <PageRows>
          <Item data-source={source.id} size="sm">
            <ItemMedia variant="icon">
              <IconDeviceDesktop />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>Not installed</ItemTitle>
              <ItemDescription>Unavailable on this computer.</ItemDescription>
            </ItemContent>
          </Item>
        </PageRows>
      </PageSection>
    );
  if (!source.found)
    return (
      <PageSection title={source.name}>
        <PageRows>
          <Item size="sm">
            <ItemContent>
              <ItemTitle>Keep in step</ItemTitle>
              <ItemDescription>
                {source.name} isn't on this computer.
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <Switch
                aria-label={`Keep ${source.name} in step`}
                checked={false}
                disabled
              />
            </ItemActions>
          </Item>
        </PageRows>
      </PageSection>
    );
  return (
    <PageSection title={source.name}>
      <PageRows>
        <Item size="sm">
          <ItemContent>
            <ItemTitle>
              {drawn ? `Sync ${source.name}` : "Keep in step"}
            </ItemTitle>
            <ItemDescription className="line-clamp-none">
              {drawn
                ? `From this computer to ${window.location.host}`
                : source.on
                  ? `OpenBot brings what's new from ${source.name} every hour.`
                  : "Off. OpenBot reads nothing from it until you turn this on."}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <Switch
              aria-label={`Keep ${source.name} in step`}
              checked={source.on}
              disabled={busy}
              onCheckedChange={(on) => onChange({ on })}
            />
          </ItemActions>
        </Item>
        <Separator />
        <Item size="sm">
          <ItemContent>
            <ItemTitle>Conversations</ItemTitle>
            <ItemDescription>
              {`Your conversations from the last ${data.windowDays} days. You can carry on any of them with a Bot.`}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <Switch
              aria-label={`Bring ${source.name} conversations`}
              checked={source.conversations}
              disabled={busy}
              onCheckedChange={(conversations) => onChange({ conversations })}
            />
          </ItemActions>
        </Item>
        <Separator />
        <Item size="sm">
          <ItemContent>
            <ItemTitle>Instructions, skills and connectors</ItemTitle>
            <ItemDescription>
              Your instructions, skills, memory and connectors. Connectors come
              over to connect again.
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <Switch
              aria-label={`Bring ${source.name} instructions, skills and connectors`}
              checked={source.setup}
              disabled={busy}
              onCheckedChange={(setup) => onChange({ setup })}
            />
          </ItemActions>
        </Item>
        {source.on ? (
          <>
            <Separator />
            <Item size="sm">
              <ItemContent>
                <ItemTitle>Last synced</ItemTitle>
                <ItemDescription className="line-clamp-none">
                  <LastSync source={source} />
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <Button
                  disabled={source.syncing || syncNowPending}
                  onClick={onSyncNow}
                  size="sm"
                  variant="outline"
                >
                  {source.syncing ? "Syncing…" : "Sync now"}
                </Button>
              </ItemActions>
            </Item>
          </>
        ) : null}
      </PageRows>
    </PageSection>
  );
}

function LastSync({ source }: { source: AgentSyncSource }) {
  if (source.syncing) return <>Syncing now.</>;
  if (source.lastError)
    return <span className="text-page-danger">{source.lastError}</span>;
  if (source.lastSyncedAt === null) return <>Not synced yet.</>;
  const when = relativeTime(new Date(source.lastSyncedAt).toISOString());
  const conversations =
    source.lastConversations === null
      ? ""
      : source.lastConversations === 1
        ? " 1 conversation came in."
        : ` ${source.lastConversations} conversations came in.`;
  const keys =
    source.lastSecretsDropped === 0
      ? ""
      : source.lastSecretsDropped === 1
        ? " 1 key stayed on this computer."
        : ` ${source.lastSecretsDropped} keys stayed on this computer.`;
  return (
    <>
      {`Synced ${when}.`}
      {conversations}
      {keys}
    </>
  );
}
