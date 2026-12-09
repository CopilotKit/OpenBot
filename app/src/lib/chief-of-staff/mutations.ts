import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import {
  resetChiefOfStaffInstructions,
  setUpChiefOfStaff,
  updateChiefOfStaffCoverage,
  updateChiefOfStaffInstructions,
} from "@/lib/api/generated/chief-of-staff/chief-of-staff";
import type { ChiefOfStaffCoverageChange } from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { channelKeys } from "@/lib/channels/queries";
import { inBackground } from "@/lib/in-background";
import {
  type ChiefOfStaffAnswer,
  type CoveredBot,
  chiefOfStaffKeys,
  type Instructions,
  ME,
} from "./queries";

/**
 * One Bot's change to what the Chief of Staff covers: switched on or off (`enabled`), and where what
 * it raises goes (`route`). Only the fields sent change.
 */
export type CoverageChange = ChiefOfStaffCoverageChange;

/** A fresh key for each write a person asks for. */
const once = () => ({ "Idempotency-Key": idempotencyKey() });

/** Everything about the Chief of Staff, read again behind the screen: the write does not wait. */
const refresh = (queryClient: QueryClient) =>
  inBackground(
    queryClient.invalidateQueries({ queryKey: chiefOfStaffKeys.all }),
  );

/**
 * Set up the person's Chief of Staff: every Bot they use covered and reporting to it, except the
 * changes sent. The answer is the Chief of Staff, whose conversation the first look runs in, live; the
 * screen opens it on success (`chiefOfStaff.conversationId`). That conversation is new, so the
 * sidebar's list is read again too.
 */
export const setUpChiefOfStaffMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: (coverage: CoverageChange[]): Promise<ChiefOfStaffAnswer> =>
      setUpChiefOfStaff(
        organizationId(),
        ME,
        once(),
        coverage.length > 0 ? { coverage } : {},
        { fallback: "Couldn't set up your Chief of Staff. Try again." },
      ),
    onSuccess: (state) => {
      queryClient.setQueryData(chiefOfStaffKeys.state, state);
      inBackground(
        queryClient.invalidateQueries({ queryKey: chiefOfStaffKeys.all }),
        queryClient.invalidateQueries({ queryKey: channelKeys.list() }),
      );
    },
  });

/**
 * Change what the Chief of Staff covers: a switch or a route, on one Bot. The answer is every Bot
 * the person uses, as saved, which is the list itself.
 */
export const updateChiefOfStaffCoverageMutationOptions = (
  queryClient: QueryClient,
) =>
  mutationOptions({
    mutationFn: async (change: CoverageChange): Promise<CoveredBot[]> =>
      (
        await updateChiefOfStaffCoverage(
          organizationId(),
          ME,
          { bots: [change] },
          once(),
          { fallback: "Couldn't change what it covers. Try again." },
        )
      ).coverage,
    onSuccess: (coverage) => {
      queryClient.setQueryData(chiefOfStaffKeys.coverage, coverage);
      refresh(queryClient);
    },
  });

const INSTRUCTIONS_FALLBACK = "Couldn't save the instructions. Try again.";

/** Put the instructions the server answered in place, and read the history again. */
const withInstructions =
  (queryClient: QueryClient) => (instructions: Instructions) => {
    queryClient.setQueryData(chiefOfStaffKeys.instructions, instructions);
    refresh(queryClient);
  };

/** Save new instructions, as a new version in the history. */
export const updateChiefOfStaffInstructionsMutationOptions = (
  queryClient: QueryClient,
) =>
  mutationOptions({
    mutationFn: (text: string): Promise<Instructions> =>
      updateChiefOfStaffInstructions(organizationId(), ME, { text }, once(), {
        fallback: INSTRUCTIONS_FALLBACK,
      }),
    onSuccess: withInstructions(queryClient),
  });

/** Put back OpenBot's current default instructions, as a new version in the history. */
export const resetChiefOfStaffInstructionsMutationOptions = (
  queryClient: QueryClient,
) =>
  mutationOptions({
    mutationFn: (): Promise<Instructions> =>
      resetChiefOfStaffInstructions(organizationId(), ME, once(), {
        fallback: "Couldn't reset the instructions. Try again.",
      }),
    onSuccess: withInstructions(queryClient),
  });
