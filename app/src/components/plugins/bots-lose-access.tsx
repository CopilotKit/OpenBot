import {
  type QueryKey,
  type UseQueryOptions,
  type UseQueryResult,
  useQuery,
} from "@tanstack/react-query";
import type { AppsLossPreview } from "@/lib/enterprise/queries";
import { loadFailure } from "@/lib/load-failure";

/**
 * WHO LOSES A CONNECTOR OR A SKILL, SAID BEFORE IT IS TAKEN. Every change that narrows who may give a
 * connector takes it off the Bots whose owners can no longer give it, and nothing comes back when it
 * widens again: locking connectors down, keeping one to admins, taking teams off one, deleting a team.
 * Taking teams off a skill, or deleting a team that holds one, does the same for the skill. So each of
 * them asks first, and its dialog says how many Bots lose which connectors and skills here, the same
 * way in every place: one count, one sentence, one mechanism.
 *
 * The confirm button waits for the count (`waiting`): it never confirms on a count that isn't there
 * yet. If the count can't be loaded, the dialog says so and that Bots still lose access, and lets the
 * admin go on. A server that doesn't offer the count takes nothing back by itself, so nothing is asked
 * and nothing is claimed there.
 */
export type BotsLoseAccessState = {
  /** Whether the server offers the count: undefined while that is on its way. */
  offers: boolean | undefined;
  preview: UseQueryResult<AppsLossPreview, Error>;
  /** Whether this change takes connectors off Bots: as the count says, or as promised when it failed. */
  takesAway: boolean;
  /** Whether the confirm button must wait: for whether a count is owed, or for the count itself. */
  waiting: boolean;
};

/**
 * Asks for the count while the dialog that shows it is drawn, where the server offers it. `options`
 * is the preview's query, asked afresh every time (`staleTime: 0`, `gcTime: 0`).
 */
export function useBotsLoseAccess<TKey extends QueryKey>(
  offers: boolean | undefined,
  options: UseQueryOptions<AppsLossPreview, Error, AppsLossPreview, TKey>,
): BotsLoseAccessState {
  const preview = useQuery({ ...options, enabled: offers === true });
  const takesAway =
    offers === true &&
    (preview.isError || (preview.data !== undefined && preview.data.bots > 0));
  const waiting =
    offers === undefined ||
    (offers === true && (preview.isPending || preview.isFetching));
  return { offers, preview, takesAway, waiting };
}

/**
 * WHETHER A NARROWING ASKS FIRST: every change that narrows goes through this, never its own
 * `offers === true`. Only a server that has said it doesn't offer the count (`false`) gets the old
 * behaviour. `undefined` is the capability still on its way, never "not offered": the change asks,
 * and its dialog's confirm waits for the answer (`useBotsLoseAccess`'s `waiting`), so nothing
 * narrows unasked while the page is still loading.
 */
export function asksFirst(offers: boolean | undefined): boolean {
  return offers !== false;
}

/** "1 Bot loses", "3 Bots lose". */
function botsLose(count: number): string {
  return count === 1 ? "1 Bot loses" : `${count} Bots lose`;
}

/** "GitHub (2), Notion (1)": each connector with how many Bots, a count never wrapped from its name. */
export function connectorsWithCounts(
  apps: readonly { name: string; bots: number }[],
): string {
  return apps.map((app) => `${app.name} (${app.bots})`).join(", ");
}

/**
 * The count, in the dialog's body: how many Bots lose which connectors, or, when it couldn't be
 * loaded, that they still lose them. `notBack` says what won't give it back, where this change has an
 * undo that doesn't (turning automatic access on again, letting Bot owners give it again).
 */
export function BotsLoseAccess({
  loss,
  notBack,
  why = "their owners can no longer give",
  failedNoun = "connectors",
}: {
  loss: BotsLoseAccessState;
  notBack?: string;
  /**
   * What Bots still lose when the count couldn't be loaded, and so can't name it: connectors, by
   * default; a skill's teams say skills, a deleted team what it holds.
   */
  failedNoun?: string;
  /**
   * Why they lose them, after "connectors": their owners can no longer give them, by default. A
   * change no owner's rule decides says its own (Every Bot turned off, a server made one person's).
   */
  why?: string;
}) {
  const { offers, preview, takesAway } = loss;
  const skills = preview.data?.skills ?? [];
  const apps = preview.data?.apps ?? [];
  // What is lost, by what the count names: connectors, skills, or both (a team deleted).
  const lost =
    skills.length === 0
      ? "connectors"
      : apps.length === 0
        ? "skills"
        : "connectors and skills";
  return (
    <>
      {offers === true && preview.isError ? (
        <p className="text-destructive text-sm" role="alert">
          {loadFailure(
            preview.error,
            "Couldn't load which Bots would lose access.",
          )}{" "}
          Bots still lose {failedNoun} {why}.
        </p>
      ) : offers === true && preview.data && preview.data.bots > 0 ? (
        <p className="text-sm">
          {botsLose(preview.data.bots)} access to {lost} {why}:{" "}
          {connectorsWithCounts([...apps, ...skills])}.
        </p>
      ) : null}
      {takesAway && notBack ? (
        <p className="text-muted-foreground text-sm">{notBack}</p>
      ) : null}
    </>
  );
}
