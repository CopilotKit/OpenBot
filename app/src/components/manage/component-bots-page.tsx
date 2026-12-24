import { useMutation, useQuery } from "@tanstack/react-query";
import { IconBolt } from "@/components/icons";
import { PageEmpty, PageShell } from "@/components/layout/page-shell";
import { BotSwitchRows } from "@/components/manage/bot-switch-rows";
import { PagedBots } from "@/components/manage/paged-bots";
import { useBotListScope } from "@/lib/agents/list-scope";
import { setComponentGrantMutationOptions } from "@/lib/components/mutations";
import { componentListQueryOptions } from "@/lib/components/queries";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { queryClient } from "@/query-client";

const COMPONENTS_FAILED = "Couldn't load components. Try again in a moment.";

/**
 * Which Bots may answer with one component: a switch per Bot, each row saying whose the Bot is.
 *
 * Its own screen, behind the component's "Available to" row. It was a dialog over the component's
 * page, which listed every Bot in the organization by name alone: each person's own copy of a Bot
 * OpenBot starts with came out as one more "General Assistant", and in an organization of a few
 * hundred people the list ran past the dialog's footer. Each switch takes effect as it is switched.
 */
export function ComponentBotsPage({ name }: { name: string }) {
  const components = useQuery(componentListQueryOptions());
  // Under Admin, every Bot in the organization, each with its owner (lib/agents/list-scope.tsx).
  const scope = useBotListScope();
  const setGrant = useMutation(setComponentGrantMutationOptions(queryClient));

  const back = {
    label: "UI components",
    linkProps: { to: "/admin/components" },
  } as const;

  // Nothing while the components are read: this app draws no loading placeholder.
  if (components.isPending) return null;
  if (components.error)
    return (
      <PageShell backButton={back} title="Available to">
        <p className="text-destructive text-sm" role="alert">
          {loadFailure(components.error, COMPONENTS_FAILED)}
        </p>
      </PageShell>
    );

  const component = components.data.find((entry) => entry.name === name);
  // A name in the address can be stale or mistyped, as on the component's own page.
  if (!component)
    return (
      <PageShell
        backButton={back}
        description="There is no component with that name."
        title="No such component"
      >
        <PageEmpty title={name}>
          It may have been renamed, or OpenBot no longer ships it.
        </PageEmpty>
      </PageShell>
    );

  const withheld = new Set(component.withheldFrom);

  return (
    <PageShell
      backButton={{
        label: component.title,
        linkProps: { to: "/admin/components/$name", params: { name } },
      }}
      description="Turn a Bot off and it never learns this component exists. Changes apply right away."
      title="Available to"
    >
      {setGrant.error ? (
        <p className="text-destructive text-sm" role="alert">
          {failureSaid(setGrant.error)}
        </p>
      ) : null}
      {/*
       * A page at a time, by name, with a search that asks the server: under Admin this is every
       * Bot in the organization (`PagedBots`). A list that couldn't be read says so; it is not a list
       * of none.
       */}
      <PagedBots
        empty={
          <PageEmpty icon={IconBolt} title="No Bots yet">
            Bots appear here once someone creates one.
          </PageEmpty>
        }
        scope={scope}
      >
        {({ bots, more }) => (
          <BotSwitchRows
            bots={bots}
            busy={(bot) =>
              setGrant.isPending && setGrant.variables?.agentId === bot.id
            }
            isOn={(bot) => !withheld.has(bot.id)}
            more={more}
            onChange={(bot, granted) =>
              setGrant.mutate({ agentId: bot.id, granted, name })
            }
            testId={(bot) => `grant-${name}-${bot.id}`}
          />
        )}
      </PagedBots>
    </PageShell>
  );
}
