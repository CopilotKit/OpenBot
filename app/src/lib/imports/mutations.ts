import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { agentKeys } from "@/lib/agents/queries";
import {
  addImportedProjectInstructions,
  startAssistantImport,
  updateImportReminder,
} from "@/lib/api/generated/imports/imports";
import type {
  AssistantImport,
  ImportReminder,
  ImportReminderInput,
} from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { channelKeys } from "@/lib/channels/queries";
import { moveKeys } from "@/lib/moves/queries";
import { drawAnswer, optimistically } from "@/lib/optimistic";
import { importKeys } from "./queries";
import { type ExportUpload, uploadExport } from "./upload";

/**
 * Everything an import can change: the imports themselves, the conversations it brought in, and the
 * apps it left to connect again (read with the move's, under `moveKeys`).
 */
function invalidateImports(queryClient: QueryClient) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: importKeys.all }),
    queryClient.invalidateQueries({ queryKey: channelKeys.all }),
    queryClient.invalidateQueries({ queryKey: moveKeys.all }),
  ]);
}

/** Uploads an export a part at a time, carrying on an unfinished one of the same file, and starts it. */
export function uploadExportMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (upload: ExportUpload): Promise<AssistantImport> =>
      uploadExport(upload),
    // Settled, not only on success: a stopped upload still left parts, which the list says.
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: importKeys.all }),
  });
}

/**
 * Starts an import again after it stopped. The server goes on from where it got to. `key` is the
 * press's: Try again pressed again on the same stop is the same start.
 */
export function retryImportMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: ({
      importId,
      key,
    }: {
      importId: string;
      key: string;
    }): Promise<AssistantImport> =>
      startAssistantImport(
        organizationId(),
        importId,
        { "Idempotency-Key": key },
        { fallback: "Couldn't start the import again. Try again." },
      ),
    onSuccess: () => invalidateImports(queryClient),
  });
}

/**
 * Turns the reminder to import a fresh export on or off, or changes how often it comes. Its switch
 * moves in the frame it is pressed in (`optimistically`) and goes back with the server's reason when
 * refused; turned off, nothing is due any more, so the bar goes at once too.
 */
export function updateImportReminderMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (input: ImportReminderInput): Promise<ImportReminder> =>
      updateImportReminder(
        organizationId(),
        input,
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Couldn't change your import reminder. Try again." },
      ),
    ...optimistically<ImportReminderInput, ImportReminder>(queryClient, {
      mutationKey: [...importKeys.reminder(), "write"],
      queryKey: importKeys.reminder(),
      apply: (reminder, input) => ({
        ...reminder,
        ...input,
        due: input.enabled === false ? [] : reminder.due,
      }),
    }),
    onSuccess: (reminder, _input, kept) =>
      drawAnswer(queryClient, importKeys.reminder(), reminder, kept),
  });
}

/**
 * Gives a project that came over without them its name and instructions, from the answer the
 * project gave to the project prompt. The import comes back as it now stands, so its screen says
 * the project is done; the Bot's name changed, so the Bots and channels are read again. `key` is the
 * paste's: every press of the same paste carries it, so a press again gets the first one's answer.
 */
export function addProjectInstructionsMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: (input: {
      importId: string;
      botId: string;
      answer: string;
      key: string;
    }): Promise<AssistantImport> =>
      addImportedProjectInstructions(
        organizationId(),
        input.importId,
        input.botId,
        { answer: input.answer },
        { "Idempotency-Key": input.key },
        { fallback: "Couldn't add the project's instructions. Try again." },
      ),
    onSuccess: (one) => {
      queryClient.setQueryData(importKeys.detail(one.id), one);
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: importKeys.all }),
        queryClient.invalidateQueries({ queryKey: agentKeys.all }),
        queryClient.invalidateQueries({ queryKey: channelKeys.all }),
      ]);
    },
  });
}

/** Refreshes what an import changed, once it finishes: called by the screen that watched it finish. */
export function importFinished(queryClient: QueryClient) {
  return invalidateImports(queryClient);
}
