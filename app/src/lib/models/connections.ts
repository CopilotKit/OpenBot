import type {
  CatalogueConnection,
  ModelCatalogue,
  ModelOption,
} from "./queries";

/**
 * Several AI connections in the model catalogue (`connections`), as the picker and a pick read them.
 *
 * With one connection, or against an OpenBot older than several, there is nothing to group: the
 * picker offers the catalogue's own models as it always did, and a pick names no connection.
 */

/**
 * The groups a picker draws: none when the catalogue has no connections or one that is the default
 * (draw it as before), otherwise every connection, the default first. A lone connection that isn't
 * the default (an older app disconnected the default) is grouped, so a pick can name it: with no
 * default, a run with no pick is refused.
 */
export function pickerGroups(
  catalogue: ModelCatalogue | undefined,
): CatalogueConnection[] {
  const connections = catalogue?.connections ?? [];
  // One connection draws as before, unless it isn't the default: then only naming it runs.
  if (
    connections.length === 0 ||
    (connections.length === 1 && connections[0]?.isDefault)
  )
    return [];
  return [
    ...connections.filter((one) => one.isDefault),
    ...connections.filter((one) => !one.isDefault),
  ];
}

/**
 * Whether there is anything to pick. With several connections the catalogue's own fields describe
 * the default, so its `choosable` says nothing about the others: when the default can't be read, or
 * there is none, the picker still offers the rest, and a stopped one says why and how to fix it.
 */
export function canChoose(catalogue: ModelCatalogue | undefined): boolean {
  return catalogue?.choosable === true || pickerGroups(catalogue).length > 0;
}

/**
 * Nothing to pick, and a default to run: one model (the server says `choosable` only for two or
 * more), a plan, or a listing that couldn't be read. The new design's model control then says Auto
 * and offers Auto alone.
 */
export function autoAlone(catalogue: ModelCatalogue | undefined): boolean {
  return (
    catalogue !== undefined &&
    !canChoose(catalogue) &&
    catalogue.models.some((model) => model.id === catalogue.default)
  );
}

/**
 * How a Bot's conversation takes its model (lib/bot-agents/queries.ts `BotModelTaking`): the person
 * picks; it hands work out and answers on its own default; it runs a model of its own; or that is
 * still on its way.
 */
export type ModelTaking = "pick" | "handsOut" | "own" | "pending";

/**
 * What a message box's model control is: the person's picker, or Auto alone, held on, with nothing
 * else to pick.
 */
export type ModelControl = "pick" | "auto";

/**
 * THE ONE RULE FOR A MESSAGE BOX'S MODEL CONTROL, shared by every box (Home, a new conversation, a
 * subthread's draft, a conversation: a main chat or a subthread) and its narrow `+` menu, through
 * `useBoxModelControl` (lib/models/model-control.ts). Null: no control.
 *
 * - A Bot on a model of its own (`own`): none, in either design. Nothing here would reach it.
 * - A Bot that picks (`pick`), or one not chosen yet: the picker where there is something to pick.
 *   With nothing to pick, today's design draws none and the new design Auto alone (`autoAlone`), as
 *   the prototype's `#models` is in every bar, its menu opening on the Auto switch.
 * - A Bot that hands work out (`handsOut`, the new design's General Assistant unless somebody set it
 *   otherwise): Auto alone in the new design, since it answers on its own default and the server
 *   uses no pick for it (the design's `returnChat` draws "Auto" in its box). Today's design never
 *   reads a Bot so (`workingMode`).
 * - Still on its way (`pending`): none yet, so no control shows for a moment and goes.
 */
export function modelControlFor(
  catalogue: ModelCatalogue | undefined,
  redesign: boolean,
  taking: ModelTaking,
): ModelControl | null {
  if (taking === "own" || taking === "pending" || catalogue === undefined)
    return null;
  if (taking === "handsOut") return redesign ? "auto" : null;
  if (canChoose(catalogue)) return "pick";
  return redesign && autoAlone(catalogue) ? "auto" : null;
}

/**
 * The connection a pick names, or the default one for null or absent. Undefined when it is not in
 * the catalogue: it was removed, or there is no default.
 */
export function connectionOf(
  catalogue: ModelCatalogue | undefined,
  id: string | null | undefined,
): CatalogueConnection | undefined {
  const connections = catalogue?.connections ?? [];
  return id
    ? connections.find((one) => one.id === id)
    : connections.find((one) => one.isDefault);
}

/**
 * One connection's models as a catalogue of their own, so what reads a catalogue (the default, an
 * option by id) reads that connection's.
 */
export function catalogueFor(
  catalogue: ModelCatalogue,
  connection: CatalogueConnection,
): ModelCatalogue {
  return {
    ...catalogue,
    default: connection.default,
    models: connection.models,
    choosable: catalogue.choosable,
  };
}

/** Every model the person can pick, across every connection. */
export function everyModel(
  catalogue: ModelCatalogue | undefined,
): ModelOption[] {
  const groups = pickerGroups(catalogue);
  return groups.length > 0
    ? groups.flatMap((one) => one.models)
    : (catalogue?.models ?? []);
}
