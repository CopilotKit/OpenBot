import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { inBackground } from "@/lib/in-background";
import { optimistically } from "@/lib/optimistic";
import {
  type DesktopAppUpdate,
  type DesktopAppUpdateCheck,
  type DesktopUsageData,
  desktopKeys,
  type IntelligenceReadiness,
  invokeDesktop,
} from "./queries";

/**
 * Turn Share usage data on or off. The desktop app keeps the choice for the next launch, stops its
 * own events and the CLI's at once, and starts the server with it the next time OpenBot starts.
 * It answers with the setting as it now stands.
 *
 * The switch moves in the frame it is pressed in (`optimistically`), and goes back with the app's
 * reason when it refuses; the answer replaces the guess.
 */
export function setUsageDataMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (share: boolean): Promise<DesktopUsageData> =>
      invokeDesktop("set_usage_data", { share }),
    ...optimistically<boolean, DesktopUsageData>(queryClient, {
      mutationKey: [...desktopKeys.usageData, "write"],
      queryKey: desktopKeys.usageData,
      apply: (usageData, share) => ({ ...usageData, shared: share }),
      // The answer is the setting as it stands: nothing to read again.
      refresh: [],
    }),
    onSuccess: (usageData) =>
      queryClient.setQueryData(desktopKeys.usageData, usageData),
  });
}

function invalidateDesktop(queryClient: QueryClient) {
  return queryClient.invalidateQueries({ queryKey: desktopKeys.all });
}

/**
 * Restart OpenBot's processes. The desktop app ends each one and its supervisor starts it again;
 * the containers, the database among them, keep running. This page's requests fail for the few
 * seconds that takes.
 *
 * "Restarting…" lasts as long as the restart, not the restart and then a read of what runs here,
 * which measures every container's memory: that read goes on behind the screen.
 */
export function restartOpenBotMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (): Promise<void> => invokeDesktop("restart"),
    onSuccess: () => inBackground(invalidateDesktop(queryClient)),
  });
}

/**
 * Stop everything OpenBot started. This page goes with it: the window shows setup, where Start is.
 * Nothing to invalidate, since nothing here will be read again.
 */
export function stopOpenBotMutationOptions() {
  return mutationOptions({
    mutationFn: (): Promise<void> => invokeDesktop("stop"),
  });
}

/**
 * Change the AI connection. The desktop app stops OpenBot and its window shows setup at the AI
 * screen, where the new choice starts OpenBot again. Like Stop, this page goes with it.
 */
export function changeAiConnectionMutationOptions() {
  return mutationOptions({
    mutationFn: (): Promise<void> => invokeDesktop("change_ai_connection"),
  });
}

/**
 * Sign out of the OpenBot this app is connected to. The desktop app ends the sign-in there, forgets
 * it on this computer and shows setup with the address still filled in. Like Stop, this page goes
 * with it.
 */
export function signOutOfConnectedOpenBotMutationOptions() {
  return mutationOptions({
    mutationFn: (): Promise<void> => invokeDesktop("sign_out"),
  });
}

/**
 * Go back to OpenBot on this computer. The desktop app signs out of the OpenBot it is connected to
 * and shows setup at the choice of where OpenBot runs. Nothing on this computer is changed by it.
 */
export function changeConnectionMutationOptions() {
  return mutationOptions({
    mutationFn: (): Promise<void> => invokeDesktop("change_connection"),
  });
}

/**
 * Move to OpenBot Cloud. The desktop app shows setup at the move, with OpenBot still running here,
 * since what moves is read from it: what moves, then the move itself. This page goes with it.
 */
export function moveToCloudMutationOptions() {
  return mutationOptions({
    mutationFn: (): Promise<void> => invokeDesktop("move_to_cloud"),
  });
}

/**
 * Check for updates now. The desktop app reads its update feed and keeps the answer, so the banner
 * reads it too. Rejects with the app's own sentence when the feed couldn't be read.
 *
 * What it found is said on its answer; the banner's offer is read again behind it. The answer is
 * not put in the offer: it names a version this person closed the banner on, which the offer keeps
 * closed.
 */
export function checkAppUpdateMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (): Promise<DesktopAppUpdateCheck> =>
      invokeDesktop("check_update"),
    onSuccess: () =>
      inBackground(
        queryClient.invalidateQueries({ queryKey: desktopKeys.appUpdate }),
      ),
  });
}

/**
 * Close the update banner on `version`, until a newer version comes out. It closes on the app's
 * answer, which is that the offer no longer names that version; the offer is read again behind it.
 */
export function dismissAppUpdateMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (version: string): Promise<void> =>
      invokeDesktop("dismiss_update", { version }),
    onSuccess: (_done, version) => {
      queryClient.setQueryData<DesktopAppUpdate>(
        desktopKeys.appUpdate,
        (offer) =>
          offer && offer.version === version
            ? { ...offer, version: null }
            : offer,
      );
      inBackground(
        queryClient.invalidateQueries({ queryKey: desktopKeys.appUpdate }),
      );
    },
  });
}

/**
 * Update and restart. The desktop app downloads the update and checks its signature while OpenBot
 * keeps running, installs it, stops OpenBot and restarts. It answers only when that failed: on
 * success this page goes away with the app, and the next Start moves OpenBot to the new release.
 */
export function installAppUpdateMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (): Promise<void> => invokeDesktop("install_update"),
    // A refusal is said on the app's answer; the offer is read again behind it.
    onSettled: () =>
      inBackground(
        queryClient.invalidateQueries({ queryKey: desktopKeys.appUpdate }),
      ),
  });
}

/**
 * Open the desktop app's log folder in the system's file manager. The desktop app opens its own
 * folder; the page never names a path. Rejects with the app's reason as a plain string.
 */
export function openLogFolderMutationOptions() {
  return mutationOptions({
    mutationFn: (): Promise<void> => invokeDesktop("open_logs"),
  });
}

/**
 * Start or stop the local Intelligence stack.
 *
 * A stop the app completed is a stack stopped, so the section says Stopped on that answer and the
 * rest is read again behind it. A start's answer does not say how ready the stack is, so the section
 * keeps saying "Starting…" until its readiness and the quick list of what runs are read again; the
 * memory figures, which take Docker seconds to sample, follow behind the screen.
 */
export function intelligenceMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (action: "start" | "stop"): Promise<void> => {
      const report = await invokeDesktop<{ outcome: string }>("intelligence", {
        action,
      });
      if (report.outcome !== "completed")
        throw new Error(
          action === "start"
            ? "OpenBot's services didn't start. Try again."
            : "OpenBot's services didn't stop. Try again.",
        );
    },
    onSuccess: (_done, action) => {
      if (action === "stop") {
        queryClient.setQueryData<IntelligenceReadiness>(
          desktopKeys.intelligence,
          "stopped",
        );
        inBackground(invalidateDesktop(queryClient));
        return;
      }
      inBackground(
        queryClient.invalidateQueries({
          queryKey: desktopKeys.status(true),
        }),
      );
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: desktopKeys.intelligence }),
        queryClient.invalidateQueries({
          queryKey: desktopKeys.status(false),
        }),
      ]);
    },
    onError: () => inBackground(invalidateDesktop(queryClient)),
  });
}
