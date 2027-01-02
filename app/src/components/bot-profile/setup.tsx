import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment, useState } from "react";
import { CallbackTokenPanel } from "@/components/agents/callback-token-panel";
import { DefaultModelSection } from "@/components/bot-profile/default-model";
import { keySummary } from "@/components/bot-profile/key-page";
import {
  ModelGatewayRow,
  showsModelGateway,
} from "@/components/bot-profile/model-gateway-row";
import {
  AGENT_URL_FIELD,
  hasConnection,
  IdentityForm,
  identityFieldsOf,
  type SetupField,
  setupFieldLink,
  shownValue,
} from "@/components/bot-profile/setup-fields";
import { BusinessComputerLink } from "@/components/edition/team-features-dialog";
import { IconChevronRight } from "@/components/icons";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { type AgentFormValues, botChange } from "@/lib/agents/form";
import {
  ISOLATED_MAKING_PUBLIC,
  ISOLATED_PUBLIC_SHARES_LOGINS,
  ISOLATION_NOT_ALLOWED,
  ISOLATION_WITHDRAWN,
  isolatedExplained,
  isolationGone,
  isolationUnavailable,
} from "@/lib/agents/isolation";
import { botKeyLink } from "@/lib/agents/key-link";
import { updateAgentMutationOptions } from "@/lib/agents/mutations";
import { publicVisibilityWords } from "@/lib/agents/public-words";
import type { AgentProfile } from "@/lib/agents/queries";
import { useBotSharing } from "@/lib/agents/sharing";
import { useBotInstructionsText } from "@/lib/bot-determined/instructions-text";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { myCapabilitiesQueryOptions } from "@/lib/enterprise/queries";
import { type Failure, failureOf, failureSaid } from "@/lib/load-failure";
import { useOrganizationAudience } from "@/lib/organizations/queries";
import { queryClient } from "@/query-client";

/** What a Bot that comes with OpenBot is, said on Setup today and in Bot settings. */
export const SYSTEM_OWNED_SAID =
  "Comes with OpenBot. It doesn't belong to a person.";

/**
 * Who a Bot is and where it runs. Editable by whoever may manage it; read-only for everyone else.
 *
 * Name, Title, What it does and Instructions are fields edited in place, with one Save
 * (`IdentityForm`), for whoever manages the Bot; anybody else reads them as rows. The Agent URL and
 * the key are a summary and a chevron, and a link to a screen of their own (`setup-fields.tsx`,
 * `key-page.tsx`). Visibility and Isolated write when picked or switched, so they stay in the row.
 */
export function SetupSections({ agent }: { agent: AgentProfile }) {
  // One person and one shared computer: nobody to see a Bot, and no computer of its own to give it.
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const update = useMutation(updateAgentMutationOptions(queryClient));
  const told = useBotInstructionsText(agent);
  // Only what was picked or switched: every other field stays as the server has it.
  const save = (patch: Partial<AgentFormValues>) =>
    update.mutateAsync({ agentId: agent.id, input: botChange(patch) });

  return (
    <>
      <PageSection title="Identity">
        {agent.canManage ? (
          <IdentityForm agent={agent} />
        ) : (
          <PageRows>
            {identityFieldsOf(agent, told).map((entry, index) => (
              <Fragment key={entry.slug}>
                {index > 0 ? <Separator /> : null}
                <FieldRow agent={agent} entry={entry} />
              </Fragment>
            ))}
          </PageRows>
        )}
      </PageSection>
      {/*
       * Who can find it and where it runs: switches and picks that write at once, so a section of
       * their own under the fields, not a second card stacked in Identity.
       */}
      <PageSection title={personal ? "Computer" : "Sharing and computer"}>
        <PageRows>
          {personal ? (
            <Item size="sm">
              <ItemContent>
                <BusinessComputerLink />
              </ItemContent>
            </Item>
          ) : (
            <>
              <VisibilityRow
                agent={agent}
                onSave={(visibility) => save({ visibility })}
              />
              <Separator />
              <IsolatedRow
                agent={agent}
                onSave={(isolated) => save({ isolated })}
              />
            </>
          )}
          {agent.systemOwned ? (
            <>
              <Separator />
              <Item size="sm">
                <ItemContent>
                  <ItemTitle>System owned</ItemTitle>
                  <ItemDescription>{SYSTEM_OWNED_SAID}</ItemDescription>
                </ItemContent>
              </Item>
            </>
          ) : null}
        </PageRows>
      </PageSection>
      <ConnectionSection agent={agent} />
      {agent.defaultModel !== undefined ? (
        <DefaultModelSection
          agent={agent}
          onSave={(defaultModel) =>
            update.mutateAsync({ agentId: agent.id, input: { defaultModel } })
          }
          saving={update.isPending}
        />
      ) : null}
    </>
  );
}

/**
 * A row that edits text: what it holds, and for whoever manages the Bot a chevron and a link to the
 * field's own screen. Anybody else reads it.
 */
function FieldRow({
  agent,
  entry,
  className,
  onOpen,
}: {
  agent: AgentProfile;
  entry: SetupField;
  /** For the description, where the row's text is the point (an address in full). */
  className?: string;
  /** Opens the field's page in place, in place of a link to its screen. */
  onOpen?: () => void;
}) {
  return (
    <Item
      render={
        !agent.canManage ? undefined : onOpen ? (
          <button onClick={onOpen} type="button" />
        ) : (
          <Link {...setupFieldLink(agent.id, entry.slug)} />
        )
      }
      size="sm"
    >
      <ItemContent>
        <ItemTitle>{entry.label}</ItemTitle>
        <ItemDescription className={className}>
          {shownValue(agent, entry)}
        </ItemDescription>
      </ItemContent>
      {agent.canManage ? (
        <ItemActions>
          <IconChevronRight className="size-4 text-muted-foreground" />
        </ItemActions>
      ) : null}
    </Item>
  );
}

/** Two named choices that write on pick: no draft worth holding, so no dialog. */
function VisibilityRow({
  agent,
  onSave,
}: {
  agent: AgentProfile;
  onSave: (visibility: AgentProfile["visibility"]) => Promise<unknown>;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<Failure | null>(null);
  // Public is everyone in this organization, by name where the app knows it.
  const everyone = publicVisibilityWords(useOrganizationAudience());
  // A private Bot can still be published or shared (`useBotSharing`): never "Only you" on one that is.
  // Where that can't be read, the row says what private means, except in Bot Admin (`viewerAccess`),
  // where the Bot may be shared and it says nothing of who.
  const sharing = useBotSharing(agent);
  const onlyTheirs =
    sharing === "private" || (sharing === null && !agent.viewerAccess);
  const privately =
    sharing === "everyone"
      ? "Everyone in the organization can use it, because it's published."
      : sharing === "people"
        ? `Only ${agent.mine ? "you" : "its owner"} and the people and teams it's shared with can use it.`
        : onlyTheirs
          ? agent.mine
            ? "Only you can see it and start conversations with it."
            : "Only its owner can start conversations with it."
          : "";
  return (
    <Item size="sm">
      <ItemContent>
        <ItemTitle>Visibility</ItemTitle>
        <ItemDescription>
          {failureSaid(error) ??
            (agent.visibility === "private"
              ? // What making it public shares is said whatever is known of who uses it now.
                [privately, agent.isolationActive && ISOLATED_MAKING_PUBLIC]
                  .filter(Boolean)
                  .join(" ")
              : agent.isolationActive
                ? `${everyone} ${ISOLATED_PUBLIC_SHARES_LOGINS}`
                : everyone)}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        {agent.canManage ? (
          <Select
            disabled={saving}
            // The label map, so the closed trigger says "Private" rather than the raw value.
            items={{ private: "Private", public: "Public" }}
            onValueChange={async (next) => {
              if (next === agent.visibility) return;
              setError(null);
              setSaving(true);
              try {
                await onSave(next as AgentProfile["visibility"]);
              } catch (failure) {
                setError(failureOf(failure, "Couldn't save. Try again."));
              } finally {
                setSaving(false);
              }
            }}
            value={agent.visibility}
          >
            <SelectTrigger aria-label="Visibility" className="w-28">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="private">Private</SelectItem>
              <SelectItem value="public">Public</SelectItem>
            </SelectContent>
          </Select>
        ) : (
          <span className="text-muted-foreground text-sm">
            {agent.visibility === "private" ? "Private" : "Public"}
          </span>
        )}
      </ItemActions>
    </Item>
  );
}

/**
 * Whether it has a computer of its own: a switch that writes when flipped, like Visibility's choice.
 *
 * The switch shows what the owner asked for. What is actually happening is the description, decided
 * by the server: a Bot whose owner lost "Isolated Bots" keeps its tick, runs on their shared computer,
 * and says so here, so that an administrator giving the switch back restores it without anybody
 * touching the Bot.
 *
 * Turning it off is never refused, so the switch stays live for an isolated Bot even where it could
 * not be turned back on. Turning it on is offered only where the deployment can make the computer
 * and the person holds the switch; anywhere else the row says which of the two is missing.
 */
export function IsolatedRow({
  agent,
  onSave,
  words,
}: {
  agent: AgentProfile;
  onSave: (isolated: boolean) => Promise<unknown>;
  /**
   * The row's title, and the sentence it says wherever the switch does what it says (on and
   * working, or off and free to turn on): Bot admin's Connectors tab names the same switch "Private
   * computer for this Bot". Every other case keeps its own sentence (withdrawn, gone, unavailable).
   */
  words?: { title: string; description: string };
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<Failure | null>(null);
  const { cloud, deploymentCant, editable, summary } = useIsolatedState(
    agent,
    words?.description,
  );

  return (
    <Item size="sm">
      <ItemContent>
        <ItemTitle id={`isolated-${agent.id}`}>
          {words?.title ?? "Isolated"}
        </ItemTitle>
        <ItemDescription className="line-clamp-none">
          {failureSaid(error) ?? summary}
        </ItemDescription>
        {cloud && deploymentCant && !agent.systemOwned && !error ? (
          <BusinessComputerLink className="text-xs" />
        ) : null}
      </ItemContent>
      <ItemActions>
        {agent.canManage && !agent.systemOwned ? (
          <Switch
            aria-labelledby={`isolated-${agent.id}`}
            checked={agent.isolated}
            disabled={saving || !editable}
            onCheckedChange={async (next) => {
              setError(null);
              setSaving(true);
              try {
                await onSave(next);
              } catch (failure) {
                setError(failureOf(failure, "Couldn't save. Try again."));
              } finally {
                setSaving(false);
              }
            }}
          />
        ) : (
          <span className="text-muted-foreground text-sm">
            {agent.isolated ? "On" : "Off"}
          </span>
        )}
      </ItemActions>
    </Item>
  );
}

/**
 * The Isolated switch's state, for every row that draws it (`IsolatedRow`, and Bot settings in the
 * new design): whether it may be switched, and what is actually happening, in words. `working` is the
 * sentence said wherever the switch does what it says (on and working, or off and free to turn on);
 * every other case keeps its own sentence (withdrawn, gone, unavailable).
 */
export function useIsolatedState(agent: AgentProfile, working?: string) {
  const { data: capabilities } = useQuery(deploymentCapabilitiesQueryOptions());
  const { data: mine } = useQuery(myCapabilitiesQueryOptions());
  const available = capabilities?.isolatedBots ?? false;
  // OpenBot Cloud gives each person one computer; the row says so and where a Bot can have its own.
  const cloud = capabilities?.hostedSignIn === true;
  const allowed = mine?.capabilities.isolatedComputers !== false;
  const isPublic = agent.visibility === "public";
  // A Bot that comes with OpenBot belongs to nobody, and the switch is a person's.
  const editable =
    agent.canManage &&
    !agent.systemOwned &&
    (agent.isolated || (available && allowed));

  // Whether the row says this OpenBot can't give a Bot a computer of its own.
  const deploymentCant = agent.isolated
    ? !agent.isolationActive && agent.isolationOffReason === "deployment"
    : !available;
  const summary = agent.systemOwned
    ? "Comes with OpenBot, so it runs on the computer of whoever is using it."
    : agent.isolated
      ? agent.isolationActive
        ? (working ?? isolatedExplained(isPublic))
        : agent.isolationOffReason === "admin"
          ? ISOLATION_WITHDRAWN
          : agent.isolationOffReason === "deployment"
            ? isolationGone(cloud)
            : sharedSummary(isPublic)
      : !available
        ? isolationUnavailable(cloud)
        : !allowed && agent.canManage
          ? ISOLATION_NOT_ALLOWED
          : (working ?? sharedSummary(isPublic));
  return { cloud, deploymentCant, editable, summary };
}

/** Where a Bot without a computer of its own runs: on the computer of whoever is using it. */
function sharedSummary(isPublic: boolean): string {
  return isPublic
    ? "Runs on the computer of whoever is using it."
    : "Runs on your computer, alongside your other Bots.";
}

/**
 * The address a Bot connected from outside OpenBot answers at, for the developer who connected it.
 * A Bot that runs inside OpenBot has no such section: what runs it is not the person's concern, and
 * there is nothing to connect.
 *
 * Under the address, the key it sits behind, for any Bot at an address of its own, whatever runs it.
 * Write-only: the row says only whether one is set (`hasAuth`, `keySummary`), since the server never
 * sends a key back. Whoever manages the Bot opens its own screen to add, replace or remove it;
 * anybody else reads the row. Before this row a Bot's key could be set only as the Bot was made, so
 * a Bot whose key stopped working, or didn't come across in a move, had no way to be given one again.
 *
 * Last, for a Bot OpenBot doesn't run, whether it may run on this OpenBot's models: an admin's switch
 * (`model-gateway-row.tsx`).
 */
export function ConnectionSection({
  agent,
  open,
}: {
  agent: AgentProfile;
  /**
   * Where the Agent URL and Key rows lead, when they open pages of their own in place (Bot settings'
   * side panel) rather than today's screens at their addresses.
   */
  open?: { agentUrl: () => void; key: () => void };
}) {
  if (!hasConnection(agent)) return null;
  const editable = agent.canManage;
  return (
    <PageSection title="Connection">
      <PageRows>
        <FieldRow
          agent={agent}
          className="line-clamp-none break-all font-mono"
          entry={AGENT_URL_FIELD}
          onOpen={open?.agentUrl}
        />
        <Separator />
        <Item
          data-bot-key=""
          render={
            !editable ? undefined : open ? (
              <button onClick={open.key} type="button" />
            ) : (
              <Link {...botKeyLink(agent.id)} />
            )
          }
          size="sm"
        >
          <ItemContent>
            <ItemTitle>Key</ItemTitle>
            <ItemDescription>{keySummary(agent)}</ItemDescription>
          </ItemContent>
          {editable ? (
            <ItemActions>
              <IconChevronRight className="size-4 text-muted-foreground" />
            </ItemActions>
          ) : null}
        </Item>
        {showsModelGateway(agent) ? <ModelGatewayRow agent={agent} /> : null}
      </PageRows>
      {agent.canManage ? (
        <CallbackTokenPanel
          agentId={agent.id}
          hasToken={agent.hasCallbackToken}
          fromOpenBot={agent.keyFromOpenBot === true}
        />
      ) : null}
    </PageSection>
  );
}
