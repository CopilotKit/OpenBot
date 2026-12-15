import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import type {
  WindowsComputerControl,
  WindowsComputerEnrollmentCode,
  WindowsComputerRecording,
  WindowsComputerRecordingStart,
  WindowsComputerRecordingStop,
} from "@/lib/api/generated/model";
import {
  createMyWindowsComputer,
  createWindowsComputerEnrollmentCode,
  releaseWindowsComputerControl,
  startWindowsComputerRecording,
  stopWindowsComputerRecording,
  takeWindowsComputerControl,
  wakeWindowsComputer,
} from "@/lib/api/generated/windows-computer/windows-computer";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { inBackground } from "@/lib/in-background";
import { type WindowsComputer, windowsComputerKeys } from "./queries";

const FALLBACK = "Couldn't change your Windows computer. Try again.";

const invalidateWindowsComputer = (queryClient: QueryClient) =>
  queryClient.invalidateQueries({ queryKey: windowsComputerKeys.all });

/**
 * The Windows computer with what the server just answered in it, who has it or what is recorded,
 * drawn at once and read again behind the screen rather than waited for. The read is polled, so one
 * already on its way, asked before the write, is dropped first.
 */
async function answered(
  queryClient: QueryClient,
  change: (computer: WindowsComputer) => WindowsComputer,
) {
  await queryClient.cancelQueries({ queryKey: windowsComputerKeys.current });
  queryClient.setQueryData<WindowsComputer | null>(
    windowsComputerKeys.current,
    (computer) => computer && change(computer),
  );
  inBackground(invalidateWindowsComputer(queryClient));
}

/** Take over the Windows computer: the Bot's actions are refused until it is handed back. */
export function takeWindowsComputerMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (): Promise<WindowsComputerControl> =>
      takeWindowsComputerControl(
        organizationId(),
        { "Idempotency-Key": idempotencyKey() },
        { fallback: FALLBACK },
      ),
    onSuccess: (control) =>
      answered(queryClient, (computer) => ({ ...computer, control })),
  });
}

/** Hand the Windows computer back to the Bot, which looks at the screen again before it acts. */
export function releaseWindowsComputerMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: async (): Promise<WindowsComputerControl> =>
      releaseWindowsComputerControl(
        organizationId(),
        { "Idempotency-Key": idempotencyKey() },
        { fallback: FALLBACK },
      ),
    onSuccess: (control) =>
      answered(queryClient, (computer) => ({ ...computer, control })),
  });
}

/** Start recording what the person does in the named programs, for OpenBot to learn from. */
export function startWindowsComputerRecordingMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: async (
      input: WindowsComputerRecordingStart,
    ): Promise<WindowsComputerRecording> =>
      startWindowsComputerRecording(
        organizationId(),
        input,
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Couldn't start recording. Try again." },
      ),
    onSuccess: (recording) =>
      answered(queryClient, (computer) => ({ ...computer, recording })),
  });
}

/** Stop the recording, saying whether the task worked. */
export function stopWindowsComputerRecordingMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: async (
      input: WindowsComputerRecordingStop,
    ): Promise<WindowsComputerRecording> =>
      stopWindowsComputerRecording(
        organizationId(),
        input,
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Couldn't stop recording. Try again." },
      ),
    onSuccess: (recording) =>
      answered(queryClient, (computer) => ({ ...computer, recording })),
  });
}

/**
 * A one-time code that connects a Windows computer to the person: shown once, works once, for fifteen minutes. Nothing
 * to read again: the page notices the computer connect on its own next read.
 */
export function createWindowsComputerEnrollmentCodeMutationOptions() {
  return mutationOptions({
    mutationFn: async (): Promise<WindowsComputerEnrollmentCode> =>
      createWindowsComputerEnrollmentCode(
        organizationId(),
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Couldn't make a code. Try again." },
      ),
  });
}

/**
 * Wake the Windows computer when it is asleep. The server answers with the computer as it is now: awake,
 * starting (`unavailableReason: "starting"`), which the page then polls until it is ready, or, when there was
 * nothing to wake, as it is (its `machine.state` says why).
 */
export function wakeWindowsComputerMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (): Promise<WindowsComputer> =>
      wakeWindowsComputer(
        organizationId(),
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Couldn't wake your Windows computer. Try again." },
      ),
    onSuccess: (woken) => answered(queryClient, () => woken),
  });
}

/**
 * Have OpenBot make the person's own Windows computer, where the organization lets people make their own (`canCreate`).
 * The server answers 202 with it being created; the page reads the computer again and shows it starting. A refusal is
 * said in the server's words.
 */
export function createMyWindowsComputerMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: async (): Promise<void> => {
      await createMyWindowsComputer(
        organizationId(),
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Couldn't create your Windows computer. Try again." },
      );
    },
    onSuccess: async () => {
      await queryClient.cancelQueries({
        queryKey: windowsComputerKeys.current,
      });
      await invalidateWindowsComputer(queryClient);
    },
  });
}
