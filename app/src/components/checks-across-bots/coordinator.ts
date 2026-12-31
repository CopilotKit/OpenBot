import { useQuery } from "@tanstack/react-query";
import {
  type ChiefOfStaffAnswer,
  chiefOfStaffKeys,
  chiefOfStaffQueryOptions,
  proactivityUsageQueryOptions,
} from "@/lib/chief-of-staff/queries";
import { useProactivityOn } from "@/lib/settings/proactivity-on";
import { morningBriefSettingsQueryOptions } from "@/lib/tasks-list/queries";
import { queryClient } from "@/query-client";

/** What reviews the Bots' checks together: the API's Chief of Staff, as its state answers it. */
export type Coordinator = NonNullable<ChiefOfStaffAnswer["chiefOfStaff"]>;

/** Who turned proactivity off for the person, as the switch says it, before the server is read. */
const offOf = (on: boolean | "admin" | undefined): string | null =>
  on === "admin" ? "admin" : on === false ? "person" : null;

/**
 * THE CHECKS ACROSS BOTS, READ WITHOUT MAKING ANY. The server makes the person's coordinator on any
 * read of it (`getChiefOfStaff`, its instructions, versions, connectors and closed items all set one
 * up when there is none), and opening a settings page must never do that ("Never auto-create a
 * coordinator", the redesign's Proactivity & reporting). So its state is read only once one is known
 * to be there, from reads that make nothing:
 *
 * - its state is already in hand (read or set up earlier in this tab);
 * - proactivity is off for the person, when the server makes none on a read;
 * - a morning brief has been sent, which only a coordinator sends;
 * - it looked this week, by the usage count.
 *
 * Until one of those says so, `known` is false and the page offers Set up, the person's own choice.
 * `settled` says the reads that decide it are in.
 */
export function useCoordinator() {
  const on = useProactivityOn();
  const brief = useQuery(morningBriefSettingsQueryOptions());
  const usage = useQuery(proactivityUsageQueryOptions());
  const held = queryClient.getQueryData<ChiefOfStaffAnswer>(
    chiefOfStaffKeys.state,
  );
  const known =
    Boolean(held?.chiefOfStaff) ||
    on === false ||
    on === "admin" ||
    Boolean(brief.data?.lastAt) ||
    Boolean(usage.data?.week.byBot.some((row) => row.chiefOfStaff));
  const state = useQuery({ ...chiefOfStaffQueryOptions(), enabled: known });
  const settled =
    known || (on !== undefined && !brief.isPending && !usage.isPending);
  return {
    known: known || Boolean(state.data?.chiefOfStaff),
    settled,
    state,
    coordinator: state.data?.chiefOfStaff ?? null,
    off: state.data ? state.data.off : offOf(on),
  };
}
