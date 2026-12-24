import type {
  LearningAutoAssignState,
  LearningPersonalReview,
  LearningSharingMode,
} from "@openbot/shared/learning";
import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import {
  approveLearningProposal,
  approvePersonLearningProposal,
  approveSkillSharing,
  createAutomaticLearningSpace,
  declineSkillSharing,
  rejectLearningProposal,
  rejectPersonLearningProposal,
  requestSkillSharing,
  startOrganizationLearningRun,
  startPersonLearningRun,
  updateLearnedSkill,
  updateLearningSettings,
  updatePersonLearningSettings,
} from "@/lib/api/generated/learning/learning";
import type {
  LearningReview,
  LearningRun,
  LearningTarget,
  PersonLearningChoices,
  SkillSharingOutcomeSharing,
  UpdateLearningSettingsRequest,
} from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { sameValue } from "@/lib/changed-fields";
import { NoAnswerError } from "@/lib/client";
import { inBackground } from "@/lib/in-background";
import { optimistically } from "@/lib/optimistic";
import {
  autoAssignState,
  type LearningProposals,
  type LearningSettings,
  learningKeys,
  type PersonalLearningSharing,
  type PersonalReview,
  type SharingRequest,
} from "./queries";

/** The admin's runs list as `learningRunsQueryOptions` reads it: newest first. */
type LearningRuns = { containerId: string | null; runs: LearningRun[] };

const FALLBACK = "Couldn't save your Learning settings. Try again.";
const DECISION_FALLBACK = "Couldn't save your decision. Try again.";
const LEARN_NOW_FALLBACK = "Couldn't start Learning. Try again.";

/** How long the server is given to answer a change to automatic approval before it counts as no answer. */
const AUTO_APPROVE_ANSWER_MS = 15_000;

/** The person signed in, as the API addresses them. */
const ME = "me";

/** A new key for each write, so a retry of it is recognised as the same one. */
const once = () => ({ "Idempotency-Key": idempotencyKey() });

/** Participation, as an admin saves it: whether Learning is on, the default space and each Bot's own. */
export type LearningParticipation = Pick<
  LearningSettings,
  "enabled" | "defaultTarget" | "bots"
>;

/** How one Bot takes part: a space of its own, none (null), or the default space. */
export type BotParticipation = LearningTarget | null | "default";

/** One answer the admin changed: what it was when they changed it, and what it is now. */
type Edit<T> = { from: T; to: T };

/**
 * What the admin changed on Participation, and nothing else: each answer they touched, with what it
 * was when they first touched it. Everything they left alone is never sent, so it follows what is
 * saved, whoever saved it (lib/changed-fields.ts): another admin's change to another Bot, or to the
 * switch, in a tab or by a Bot, is kept.
 */
export type ParticipationEdits = {
  enabled?: Edit<boolean>;
  defaultTarget?: Edit<LearningTarget | null>;
  bots: Record<string, Edit<BotParticipation>>;
};

export const NO_EDITS: ParticipationEdits = { bots: {} };

/** How a Bot takes part as `settings` say. */
export function botParticipation(
  settings: LearningParticipation,
  botId: string,
): BotParticipation {
  return Object.hasOwn(settings.bots, botId)
    ? (settings.bots[botId] ?? null)
    : "default";
}

/** The edits with one more answer, remembering what it was as saved the first time it changed. */
export function edited(
  edits: ParticipationEdits,
  saved: LearningParticipation,
  change:
    | { enabled: boolean }
    | { defaultTarget: LearningTarget | null }
    | { botId: string; to: BotParticipation },
): ParticipationEdits {
  if ("enabled" in change)
    return {
      ...edits,
      enabled: {
        from: edits.enabled?.from ?? saved.enabled,
        to: change.enabled,
      },
    };
  if ("defaultTarget" in change)
    return {
      ...edits,
      defaultTarget: {
        from: edits.defaultTarget
          ? edits.defaultTarget.from
          : saved.defaultTarget,
        to: change.defaultTarget,
      },
    };
  const was = edits.bots[change.botId];
  return {
    ...edits,
    bots: {
      ...edits.bots,
      [change.botId]: {
        from: was ? was.from : botParticipation(saved, change.botId),
        to: change.to,
      },
    },
  };
}

/** Participation as the page shows it: what is saved, with the admin's answers over it. */
export function shownParticipation(
  saved: LearningParticipation,
  edits: ParticipationEdits,
): LearningParticipation {
  const bots = { ...saved.bots };
  for (const [botId, edit] of Object.entries(edits.bots)) {
    if (edit.to === "default") delete bots[botId];
    else bots[botId] = edit.to;
  }
  return {
    enabled: edits.enabled ? edits.enabled.to : saved.enabled,
    defaultTarget: edits.defaultTarget
      ? edits.defaultTarget.to
      : saved.defaultTarget,
    bots,
  };
}

/**
 * The save: only the answers that differ from what they were when the admin changed them. Each Bot
 * whose answer changed is named on its own (`botChanges`, `botsToDefault`), never the whole map.
 */
export function participationChange(
  edits: ParticipationEdits,
): UpdateLearningSettingsRequest {
  const change = {} as UpdateLearningSettingsRequest;
  if (edits.enabled && !sameValue(edits.enabled.from, edits.enabled.to))
    change.enabled = edits.enabled.to;
  if (
    edits.defaultTarget &&
    !sameValue(edits.defaultTarget.from, edits.defaultTarget.to)
  )
    change.defaultTarget = edits.defaultTarget.to;
  const botChanges: Record<string, LearningTarget | null> = {};
  const botsToDefault: string[] = [];
  for (const [botId, edit] of Object.entries(edits.bots)) {
    if (sameValue(edit.from, edit.to)) continue;
    if (edit.to === "default") botsToDefault.push(botId);
    else botChanges[botId] = edit.to;
  }
  if (Object.keys(botChanges).length > 0) change.botChanges = botChanges;
  if (botsToDefault.length > 0) change.botsToDefault = botsToDefault;
  return change;
}

/**
 * Save Participation: only what the admin changed (`participationChange`). Who approves is saved
 * from its own dialog, so it is never sent from here.
 */
export async function saveLearningSettings(
  change: UpdateLearningSettingsRequest,
): Promise<LearningSettings> {
  return (
    await updateLearningSettings(organizationId(), change, once(), {
      fallback: "Learning settings could not be saved.",
    })
  ).settings;
}

/** Create the project's container with the deployment's credential, then report what assignment found. */
export async function createLearningContainer(): Promise<LearningAutoAssignState | null> {
  return autoAssignState(
    (
      await createAutomaticLearningSpace(organizationId(), once(), {
        fallback: "The Learning container could not be created.",
      })
    ).automatic,
  );
}

/**
 * The writes to the person's own sharing choices, one key for all of them: they change one read, so
 * the read after them waits for the last one in flight (`optimistically`).
 */
export const personalSharingWriteKey = [
  ...learningKeys.personal,
  "write",
] as const;
/** A write of one skill's switch, or a request to share one, read by that skill's row. */
export const skillSharingWriteKey = [
  ...personalSharingWriteKey,
  "skill",
] as const;

/** One of the person's own learned skills, changed in the sharing read. */
const withSkill = (
  data: PersonalLearningSharing,
  name: string,
  change: Partial<NonNullable<PersonalLearningSharing["skills"]>[number]>,
): PersonalLearningSharing => ({
  ...data,
  skills:
    data.skills?.map((skill) =>
      skill.name === name ? { ...skill, ...change } : skill,
    ) ?? null,
});

/**
 * Who else's Bots use your Skills: only yours, everyone's, or the ones you open. The choice moves in
 * the frame it is pressed in (`optimistically`) and goes back with the server's reason when refused.
 */
export function setLearningSharingModeMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: (mode: LearningSharingMode): Promise<PersonLearningChoices> =>
      updatePersonLearningSettings(organizationId(), ME, { mode }, once(), {
        fallback: FALLBACK,
      }),
    ...optimistically<LearningSharingMode, PersonalLearningSharing>(
      queryClient,
      {
        mutationKey: [...personalSharingWriteKey, "mode"],
        among: personalSharingWriteKey,
        queryKey: learningKeys.personal,
        apply: (data, mode) => ({ ...data, mode }),
      },
    ),
  });
}

/** Opens one of your Skills to every Bot, or closes it again. Its switch moves when pressed. */
export function setLearnedSkillOpenMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      name: string;
      open: boolean;
    }): Promise<void> => {
      await updateLearnedSkill(
        organizationId(),
        ME,
        variables.name,
        { open: variables.open },
        once(),
        { fallback: FALLBACK },
      );
    },
    ...optimistically<{ name: string; open: boolean }, PersonalLearningSharing>(
      queryClient,
      {
        mutationKey: skillSharingWriteKey,
        among: personalSharingWriteKey,
        queryKey: learningKeys.personal,
        apply: (data, { name, open }) => withSkill(data, name, { open }),
      },
    ),
  });
}

/** Every Learning read again, behind the screen, for what an answer did not say. */
function refreshLearning(queryClient: QueryClient) {
  inBackground(queryClient.invalidateQueries({ queryKey: learningKeys.all }));
}

/** A proposal as a review left it, on a list of proposals: its status and what it published. */
function reviewed<T extends { id: string }>(
  proposals: T[],
  review: LearningReview,
): T[] {
  return proposals.map((proposal) =>
    proposal.id === review.proposalId
      ? {
          ...proposal,
          status: review.status,
          publishedSkillId: review.publishedSkillId,
        }
      : proposal,
  );
}

/**
 * Approve a proposed skill, which publishes it to the space's Bots, or reject it. Never shown
 * decided before the server says so: the dialog's buttons wait, and it says what was decided on the
 * server's answer, which the list draws at once. Every Learning read follows behind the screen.
 */
export function reviewLearningProposalMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: (variables: {
      proposalId: string;
      decision: "approve" | "reject";
      agentId?: string;
    }): Promise<LearningReview> =>
      (variables.decision === "approve"
        ? approveLearningProposal
        : rejectLearningProposal)(
        organizationId(),
        variables.proposalId,
        once(),
        variables.agentId ? { botId: variables.agentId } : {},
        { fallback: DECISION_FALLBACK },
      ),
    onSuccess: (review, { agentId }) => {
      queryClient.setQueryData<LearningProposals>(
        learningKeys.proposals(agentId),
        (list) =>
          list && { ...list, proposals: reviewed(list.proposals, review) },
      );
      refreshLearning(queryClient);
    },
  });
}

/**
 * Learn now: start a Learning run on a Bot's space, or the default, over every finished conversation.
 * The page says it started on the server's answer, the run it started, which the runs list shows at
 * once; every Learning read follows behind the screen.
 */
export function startLearningRunMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (agentId?: string): Promise<LearningRun> =>
      startOrganizationLearningRun(
        organizationId(),
        once(),
        agentId ? { botId: agentId } : {},
        { fallback: LEARN_NOW_FALLBACK },
      ),
    onSuccess: (run, agentId) => {
      queryClient.setQueryData<LearningRuns>(
        learningKeys.runs(agentId),
        (list) =>
          list && !list.runs.some((each) => each.id === run.id)
            ? { ...list, runs: [run, ...list.runs] }
            : list,
      );
      refreshLearning(queryClient);
    },
  });
}

/** Approve or reject a proposal in one of a person's own spaces. `personId` is `me` for your own. */
function reviewPersonProposal(variables: {
  personId: string;
  containerId: string;
  proposalId: string;
  decision: "approve" | "reject";
}): Promise<LearningReview> {
  return (
    variables.decision === "approve"
      ? approvePersonLearningProposal
      : rejectPersonLearningProposal
  )(
    organizationId(),
    variables.personId,
    variables.proposalId,
    once(),
    { containerId: variables.containerId },
    { fallback: DECISION_FALLBACK },
  );
}

/** One of the person's own spaces, changed in their review. */
function inSpace(
  queryClient: QueryClient,
  containerId: string,
  change: (
    space: PersonalReview["spaces"][number],
  ) => PersonalReview["spaces"][number],
) {
  queryClient.setQueryData<PersonalReview>(
    learningKeys.review,
    (review) =>
      review && {
        ...review,
        spaces: review.spaces.map((space) =>
          space.containerId === containerId ? change(space) : space,
        ),
      },
  );
}

/**
 * Approve a skill proposed from your own recordings, which publishes it to your Bots, or reject it.
 * Never shown decided before the server says so: the dialog says what was decided on the server's
 * answer, and the proposal leaves the list of those waiting at once. Every Learning read follows
 * behind the screen.
 */
export function reviewPersonalProposalMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: (variables: {
      container: string;
      proposalId: string;
      decision: "approve" | "reject";
    }): Promise<LearningReview> =>
      reviewPersonProposal({
        personId: ME,
        containerId: variables.container,
        proposalId: variables.proposalId,
        decision: variables.decision,
      }),
    onSuccess: (review, { container }) => {
      inSpace(queryClient, container, (space) => ({
        ...space,
        proposals: space.proposals && reviewed(space.proposals, review),
      }));
      refreshLearning(queryClient);
    },
  });
}

/**
 * Learn now: start a Learning run over one of your own spaces. The server answers with the run it
 * started, which the space's row shows at once; every Learning read follows behind the screen.
 */
export function startPersonalLearningRunMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: (container: string): Promise<LearningRun> =>
      startPersonLearningRun(
        organizationId(),
        ME,
        once(),
        { containerId: container },
        { fallback: LEARN_NOW_FALLBACK },
      ),
    onSuccess: (run, container) => {
      inSpace(queryClient, container, (space) => ({
        ...space,
        latestRun: run,
      }));
      refreshLearning(queryClient);
    },
  });
}

/** Approve a skill proposed from a person's own recordings, which publishes it to their Bots, or reject it. */
export function reviewPersonProposalMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (variables: {
      userId: string;
      containerId: string;
      proposalId: string;
      decision: "approve" | "reject";
    }): Promise<LearningReview> =>
      reviewPersonProposal({
        personId: variables.userId,
        containerId: variables.containerId,
        proposalId: variables.proposalId,
        decision: variables.decision,
      }),
    // The dialog says what was decided on the server's answer; the lists are read again behind it.
    onSuccess: () =>
      inBackground(
        queryClient.invalidateQueries({ queryKey: learningKeys.all }),
      ),
  });
}

/**
 * Ask an admin to open one of your skills to every Bot. The skill reads "Asked to share" from the
 * frame it is pressed in (`optimistically`); a refusal takes that back with the server's reason.
 * What an admin sees is read again behind the screen.
 */
export function requestSkillSharingMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (name: string): Promise<void> => {
      await requestSkillSharing(organizationId(), ME, name, once(), {
        fallback: "Couldn't send your request. Try again.",
      });
    },
    ...optimistically<string, PersonalLearningSharing>(queryClient, {
      mutationKey: [...skillSharingWriteKey, "request"],
      among: personalSharingWriteKey,
      queryKey: learningKeys.personal,
      apply: (data, name) => withSkill(data, name, { sharing: "requested" }),
      refresh: [learningKeys.all],
    }),
  });
}

/**
 * Approve or decline a person's request to open a skill to every Bot, by the request's id.
 *
 * Never shown decided before the server says so: the dialog's buttons wait, and it closes on the
 * server's answer, with the request out of the list at once. A refusal reads the list again, behind
 * the screen, since it may mean the request changed.
 */
export function decideSharingMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      requestId: string;
      decision: "approve" | "decline";
      requestedAt: string;
    }): Promise<SkillSharingOutcomeSharing> =>
      (
        await (variables.decision === "approve"
          ? approveSkillSharing
          : declineSkillSharing)(
          organizationId(),
          variables.requestId,
          { requestedAt: variables.requestedAt },
          once(),
          { fallback: DECISION_FALLBACK },
        )
      ).sharing,
    onSuccess: (_sharing, { requestId }) => {
      queryClient.setQueryData<SharingRequest[]>(
        learningKeys.sharingRequests,
        (requests) => requests?.filter((request) => request.id !== requestId),
      );
      inBackground(
        queryClient.invalidateQueries({ queryKey: learningKeys.all }),
      );
    },
    onError: () =>
      inBackground(
        queryClient.invalidateQueries({ queryKey: learningKeys.all }),
      ),
  });
}

/**
 * Choose who approves the skills learned from people's own recordings. The dialog closes on the
 * server's answer, the settings as saved, which the page draws at once.
 */
export function savePersonalReviewMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (
      personalReview: LearningPersonalReview,
    ): Promise<LearningSettings> =>
      (
        await updateLearningSettings(
          organizationId(),
          { personalReview },
          once(),
          { fallback: "Couldn't save who approves. Try again." },
        )
      ).settings,
    onSuccess: (settings) => {
      queryClient.setQueryData(learningKeys.settings, settings);
      inBackground(
        queryClient.invalidateQueries({ queryKey: learningKeys.all }),
      );
    },
  });
}

/**
 * Switch automatic approval of the skills learned from your own recordings on or off. Not ahead of
 * the server: on native Self-Contained a change counts only once Learning took it, so the switch
 * stays where it was, dimmed, until the server answers, moves to the choice as saved, and stays put
 * with the server's reason when refused. A server that doesn't answer within
 * {@link AUTO_APPROVE_ANSWER_MS} is no answer: the switch stays put and says so, as when the network
 * failed. Every Learning read follows behind the screen, so a change the server made after all shows.
 */
export function saveAutoApproveMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationKey: [...learningKeys.review, "auto-approve"],
    mutationFn: async (
      autoApprove: boolean,
    ): Promise<PersonLearningChoices> => {
      const signal = AbortSignal.timeout(AUTO_APPROVE_ANSWER_MS);
      try {
        return await updatePersonLearningSettings(
          organizationId(),
          ME,
          { autoApprove },
          once(),
          {
            fallback: "Couldn't save automatic approval. Try again.",
            signal,
          },
        );
      } catch (error) {
        if (signal.aborted) throw new NoAnswerError(error);
        throw error;
      }
    },
    onSuccess: ({ autoApprove }) =>
      queryClient.setQueryData<PersonalReview>(
        learningKeys.review,
        (review) => review && { ...review, autoApprove },
      ),
    // Not waited for: the switch is free again on the server's answer, with the reads still out.
    onSettled: () => {
      inBackground(
        queryClient.invalidateQueries({ queryKey: learningKeys.all }),
      );
    },
  });
}
