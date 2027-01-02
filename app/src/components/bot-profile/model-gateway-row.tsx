import { useMutation, useQuery } from "@tanstack/react-query";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { setModelGatewayMutationOptions } from "@/lib/agents/mutations";
import {
  type AgentProfile,
  agentModelGatewayQueryOptions,
  type ModelGateway,
} from "@/lib/agents/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { ClientError } from "@/lib/client";
import { failureOf, failureSaid, loadFailure } from "@/lib/load-failure";
import { NotReadYet } from "@/lib/value-unknown";
import { queryClient } from "@/query-client";

/** The row's title, which also names its switch. */
export const MODEL_GATEWAY_TITLE = "Use this OpenBot's models";

const GATEWAY_UNREAD =
  "Couldn't load whether this Bot uses OpenBot's models. Try again in a moment.";

/**
 * Whether this row belongs on a Bot's Connection section: a Bot at an address of its own that OpenBot
 * doesn't run (an engine OpenBot runs always uses its models), read by whoever may read the switch,
 * its owner or an admin, which is who `canManage` is true for.
 */
export function showsModelGateway(agent: AgentProfile): boolean {
  return agent.canManage && !agent.keyFromOpenBot && !agent.builtIn;
}

/**
 * What the switch means for this Bot now, in words, from the server's verdicts alone: `inUse` is what
 * the next run does, and `on`, `declared` and `applies` say why it isn't when it isn't. Who last
 * changed it follows, where the server names them.
 */
export function modelGatewaySummary(
  gateway: ModelGateway,
  admin: boolean,
): string {
  const state = !gateway.applies
    ? "This OpenBot can't offer its models to a Bot at another address."
    : gateway.inUse
      ? "Its runs use this OpenBot's models, and your organization pays for them."
      : gateway.on
        ? gateway.declared === false
          ? "On, but this Bot doesn't ask for OpenBot's models, so it still uses its own."
          : "On. Couldn't reach this Bot just now to check it can use them."
        : gateway.declared === true
          ? admin
            ? "This Bot can run on this OpenBot's models. Turn it on to let it, and your organization pays for what it uses."
            : "This Bot can run on this OpenBot's models once an admin turns it on."
          : gateway.declared === false
            ? "This Bot doesn't ask for OpenBot's models. It uses its own."
            : "Off. This Bot uses its own models.";
  const who = gateway.changedBy?.name;
  return who
    ? `${state} Turned ${gateway.on ? "on" : "off"} by ${who}.`
    : state;
}

/**
 * Whether a connected Bot runs on this OpenBot's models: a switch only an admin holds, off until one
 * turns it on. It spends the organization's money and hands the Bot's address a short-lived key, so
 * the Bot's owner, if not an admin, reads it and can't change it; the server refuses them too.
 *
 * Switching writes at once, like Isolated's switch. Where this OpenBot can't offer its models, an
 * admin may still turn it off but not on. A server older than the switch answers 404, and the row
 * isn't drawn: a newer app against an older server shows nothing it can't do.
 */
export function ModelGatewayRow({ agent }: { agent: AgentProfile }) {
  const gateway = useQuery(agentModelGatewayQueryOptions(agent.id));
  const me = useQuery(currentUserQueryOptions()).data;
  const admin = isOrganizationAdmin(me?.role);
  const change = useMutation(setModelGatewayMutationOptions(queryClient));
  const titleId = `model-gateway-${agent.id}`;

  if (gateway.error instanceof ClientError && gateway.error.status === 404)
    return null;
  // Not read yet: the row keeps its place, and says it is loading or couldn't load.
  if (gateway.isPending)
    return (
      <>
        <Separator />
        <Item data-model-gateway="" size="sm">
          <ItemContent>
            <ItemTitle id={titleId}>{MODEL_GATEWAY_TITLE}</ItemTitle>
            <NotReadYet
              loading="Loading whether this Bot uses OpenBot's models"
              read={gateway}
              said={GATEWAY_UNREAD}
              shape="line"
            />
          </ItemContent>
        </Item>
      </>
    );

  const data = gateway.data;
  const description = gateway.error
    ? loadFailure(gateway.error, GATEWAY_UNREAD)
    : (failureSaid(
        change.error
          ? failureOf(change.error, "Couldn't save. Try again.")
          : null,
      ) ?? (data ? modelGatewaySummary(data, admin) : null));

  return (
    <>
      <Separator />
      <Item data-model-gateway="" size="sm">
        <ItemContent>
          <ItemTitle id={titleId}>{MODEL_GATEWAY_TITLE}</ItemTitle>
          <ItemDescription className="line-clamp-none">
            {description}
          </ItemDescription>
        </ItemContent>
        {data ? (
          <ItemActions>
            {admin ? (
              <Switch
                aria-labelledby={titleId}
                checked={change.isPending ? change.variables.on : data.on}
                disabled={change.isPending || (!data.applies && !data.on)}
                onCheckedChange={(on) => {
                  change.reset();
                  change.mutate({ agentId: agent.id, on });
                }}
              />
            ) : (
              <span className="text-muted-foreground text-sm">
                {data.on ? "On" : "Off"}
              </span>
            )}
          </ItemActions>
        ) : null}
      </Item>
    </>
  );
}
