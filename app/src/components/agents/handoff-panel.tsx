import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useMutationState,
  useQuery,
} from "@tanstack/react-query";
import { Fragment, useState } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { BotTypeahead } from "@/components/agents/bot-typeahead";
import { IconArrowsExchange, IconBolt, IconLock } from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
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
import { handoffRoster } from "@/lib/agents/handoff-roster";
import {
  type HandoffGrantChange,
  handoffGrantWriteKey,
  setHandoffGrantMutationOptions,
} from "@/lib/agents/mutations";
import {
  type AgentProfile,
  agentHandoffQueryOptions,
  botPagesQueryOptions,
  botsByIdQueryOptions,
} from "@/lib/agents/queries";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { queryClient } from "@/query-client";

/** The name of the choice, on Setup today and as Bot settings' row and page. */
export const HANDOFF_TITLE = "Bots it can ask";

/**
 * Whether the choice has anything to show this person: nothing at all when they can't change it and
 * there is nothing to read. Today's section and Bot settings' row ask this one rule.
 */
export function showsHandoffs(
  handoff: { canGrant: boolean; reachable: string[] } | undefined,
): boolean {
  return (
    handoff !== undefined && (handoff.canGrant || handoff.reachable.length > 0)
  );
}

/**
 * Which Bots this one may hand work to.
 *
 * On the Bot's own screen rather than in the connector catalogue: a catalogue entry has a fixed list
 * of tools somebody else maintains, and the Bots a deployment has are whatever was made here. It is
 * also the question a person asks while looking at a Bot, not while looking at a vendor.
 *
 * DIRECTIONAL, and said so on the screen, because the pair is the one thing about this that is easy
 * to get backwards: this is who this Bot may ask, not who may ask it.
 *
 * One row per Bot it may ask, with a Switch: the grant is one boolean that takes effect when
 * switched, which is exactly the row kind a Switch means everywhere else in this app. A Bot to allow
 * is found by typing its name: the server searches every Bot the person can reach, a page at a time,
 * so a person who can reach hundreds never waits for all of them to load, and a Bot past the first
 * page is found as quickly as the first. Choosing one switches it on and gives it a row. A row
 * switched off stays until the page is left, so a slip is switched straight back on.
 *
 * A whole page section of its own, and nothing at all when there is nothing to say to somebody who
 * cannot change it.
 */
export function HandoffPanel({
  agentId,
  titled = true,
}: {
  agentId: string;
  /** False where the page around it is already titled "Bots it can ask" (Bot settings). */
  titled?: boolean;
}) {
  const handoff = useQuery(agentHandoffQueryOptions(agentId));
  /*
   * The Bots switched on or off on this visit, and those chosen from the search, so a row does not
   * vanish under the pointer when its grant is taken away, and a Bot just chosen is drawn before
   * the read of it by id comes back.
   */
  const [touched, setTouched] = useState<string[]>([]);
  const [chosen, setChosen] = useState<Record<string, AgentProfile>>({});
  const [last, setLast] = useState<AgentProfile | null>(null);
  const reachable = handoff.data?.reachable ?? [];
  const rowIds = [...new Set([...reachable, ...touched])].filter(
    (id) => id !== agentId,
  );
  /*
   * Only the Bots it may ask, by id, shown and hidden alike: never the whole list. Hiding is a
   * per-person display preference the grants are not filtered by, so a grant pointing at a Bot this
   * person hid is still read here and can still be taken away (`handoffRoster`).
   */
  const rows = useQuery({
    ...botsByIdQueryOptions(rowIds),
    placeholderData: keepPreviousData,
  });
  /* Whether there is any other Bot to ask at all: the first two of the list, nothing more. */
  const anyOther = useInfiniteQuery({
    ...botPagesQueryOptions({ limit: 2 }),
    enabled: handoff.data !== undefined && rowIds.length === 0,
  });
  const setGrant = useMutation(
    setHandoffGrantMutationOptions(queryClient, agentId),
  );
  /*
   * The Bots whose switch has a write out. Each row waits on its own alone: pressing one leaves
   * every other switch as it was.
   */
  const changing = useMutationState({
    filters: { mutationKey: handoffGrantWriteKey(agentId), status: "pending" },
    select: (write) =>
      (write.state.variables as HandoffGrantChange | undefined)?.ref,
  });

  if (handoff.isPending || !handoff.data) return null;
  const { enabled, canGrant, grantable } = handoff.data;

  const known = new Map<string, AgentProfile>(
    Object.entries(chosen) as [string, AgentProfile][],
  );
  for (const bot of rows.data ?? []) known.set(bot.id, bot);
  // By name, so the rows keep their places however the server lists the grants.
  const drawn = rowIds
    .flatMap((id) => {
      const bot = known.get(id);
      return bot ? [bot] : [];
    })
    .sort(
      (one, other) =>
        one.name.localeCompare(other.name, undefined, {
          sensitivity: "base",
        }) || one.id.localeCompare(other.id),
    );

  // A Bot may not be granted itself, and the server refuses it, so it is not offered here either.
  const { candidates, granted } = handoffRoster({
    agentId,
    roster: drawn.filter((bot) => !bot.hidden),
    hidden: drawn.filter((bot) => bot.hidden),
    reachable,
    grantable,
  });

  // Nothing to say to somebody who cannot change it and has nothing to read.
  if (!showsHandoffs(handoff.data)) return null;

  const noOthers =
    rowIds.length === 0 &&
    anyOther.data !== undefined &&
    !anyOther.data.pages[0]?.bots.some((bot) => bot.id !== agentId);
  const readFailure =
    rows.data === undefined && rowIds.length > 0 ? rows.error : null;

  const turn = (bot: AgentProfile, next: boolean) => {
    setTouched((now) => (now.includes(bot.id) ? now : [...now, bot.id]));
    setGrant.mutate({ agentId, ref: bot.id, granted: next });
  };

  return (
    <PageSection
      count={grantable && rowIds.length > 0 ? granted : undefined}
      description="Choose which Bots this Bot can ask for help. Their answers appear in the same conversation under their own names. This does not change who can ask this Bot for help."
      title={titled ? HANDOFF_TITLE : undefined}
    >
      {/* Facts about the deployment rather than rows to act on, so said as sentences. */}
      {enabled ? null : (
        <PageEmpty icon={IconArrowsExchange} title="Handoffs are off">
          An admin turned off handing work between Bots. These settings are
          kept, and they apply again once it's back on.
        </PageEmpty>
      )}

      {grantable ? null : (
        <PageEmpty icon={IconLock} title="Can't hand off work">
          This Bot can't hand work to other Bots. Other Bots can still hand work
          to it.
        </PageEmpty>
      )}

      {setGrant.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {failureSaid(setGrant.error)}
        </p>
      ) : null}

      {/* The Bots it may ask, unread, are not none: say they couldn't be read instead. */}
      {readFailure ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {loadFailure(
            readFailure,
            "Couldn't load your Bots. Try again in a moment.",
          )}
        </p>
      ) : null}
      {grantable && noOthers ? (
        <PageEmpty icon={IconBolt} title="No other Bots yet">
          When there are more, you can let this Bot ask them here.
        </PageEmpty>
      ) : null}

      {canGrant && grantable && !noOthers ? (
        <div className="mt-2">
          <BotTypeahead
            announcement={
              last ? `This Bot can now ask ${last.name}` : undefined
            }
            chooseWord="Allow"
            label="Bots to let this Bot ask"
            name="Find a Bot to let this Bot ask"
            onChoose={(bot) => {
              setChosen((now) => ({ ...now, [bot.id]: bot }));
              setLast(bot);
              turn(bot, true);
            }}
            placeholder="Find a Bot by name"
            unavailable={(bot) =>
              bot.id === agentId
                ? "This Bot"
                : reachable.includes(bot.id)
                  ? "Can ask it"
                  : null
            }
          />
        </div>
      ) : null}

      {candidates.length > 0 ? (
        <PageRows>
          {candidates.map((candidate, index) => (
            <Fragment key={candidate.id}>
              {index > 0 ? <Separator /> : null}
              <Item size="sm">
                <ItemMedia>
                  <AbstractAvatar
                    finish={candidate.finish}
                    name={candidate.name}
                    seed={candidate.avatarSeed}
                    size={28}
                  />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{candidate.name}</ItemTitle>
                  {/*
                   * Said on the row, because otherwise it is a coworker that is not on your roster
                   * appearing in a list with no explanation. It is here only because this Bot may
                   * already ask it, and that is the sentence a person needs to decide what to do.
                   */}
                  <ItemDescription>
                    {candidate.hidden
                      ? `${candidate.title} · hidden from your Bots list`
                      : candidate.title}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Switch
                    aria-label={`Let this Bot ask ${candidate.name}`}
                    checked={reachable.includes(candidate.id)}
                    disabled={!canGrant || changing.includes(candidate.id)}
                    onCheckedChange={(next: boolean) => turn(candidate, next)}
                  />
                </ItemActions>
              </Item>
            </Fragment>
          ))}
        </PageRows>
      ) : null}

      {canGrant ? null : (
        <PageEmpty icon={IconLock} title="Set by an admin">
          An admin decides which Bots this one can ask.
        </PageEmpty>
      )}
    </PageSection>
  );
}
