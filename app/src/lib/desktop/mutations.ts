import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { inBackground } from "@/lib/in-background";
import { drawAnswer, optimistically } from "@/lib/optimistic";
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
    onSuccess: (usageData, _share, kept) =>
      drawAnswer(queryClient, desktopKeys.usageData, usageData, kept),
  });
}

function invalidateDesktop(queryClient: QueryClient) {
  return queryClient.invalidateQueries({ queryKey: desktopKeys.all });
}

/**
 * Open earlier OpenBot. The desktop app gives its warning in its own dialog; with its Open, it
 * shows setup, which starts it with its routines off, and this page goes with it.
 */
export function openEarlierOpenBotMutationOptions() {
  return mutationOptions({
    mutationFn: (): Promise<void> => invokeDesktop("open_earlier"),
  });
}

/**
 * Remove earlier OpenBot. The desktop app asks its question in its own dialog, and removes it only
 * on that dialog's Remove: the page never says yes. Rejects with the desktop app's sentence when
 * parts of it couldn't be removed; the section is read again either way.
 */
export function removeEarlierOpenBotMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (): Promise<string[]> => invokeDesktop("remove_earlier"),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: desktopKeys.earlier }),
  });
}

/** Try again, after the earlier OpenBot didn't stop. */
export function stopEarlierOpenBotMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (): Promise<void> => invokeDesktop("stop_earlier"),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: desktopKeys.earlier }),
  });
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

/** Where a renewal got to: done, or waiting on the person for the agreement or a sign-in. */
export type LicenceRenewal =
  | { step: "renewed" }
  /** CopilotKit asks for its license agreement to be accepted again: this one. */
  | { step: "agreement"; url: string; version: string }
  /** The desktop app's CopilotKit sign-in has ended, and renewing needs it. */
  | { step: "sign-in" }
  /**
   * The license belongs to another organization than the one the sign-in is in now: renewing needs
   * the sign-in to that one. By name, as the desktop app reads them.
   */
  | {
      step: "other-organization";
      licenceOrganization: string;
      signedInOrganization: string;
      /** The person just signed in again to switch, and it is still the other organization. */
      again: boolean;
    }
  /** The license service won't renew this license, and nothing here can change that: get help. */
  | { step: "get-help" };

/**
 * Renew the free license of the backend on this computer, as the license banner asks.
 *
 * First with nothing accepted, which renews only where CopilotKit asks for no agreement; when it
 * does ask, the answer names the agreement for the person to read and accept, and they renew again
 * with its version (`accepted`). Their click is the acceptance, never this code. When the CopilotKit
 * sign-in has ended, `signIn` runs the desktop app's sign-in first (the browser opens for it), then
 * renews. `switchAccount` (another organization's license) signs the CLI out first, so the browser
 * opens for the organization the person switched to, as the setup window's sign-in does. Rejects
 * when it didn't renew for any other reason, for the banner to say so.
 */
export function renewLicenceMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async ({
      accepted,
      signIn,
      switchAccount,
    }: {
      accepted?: string;
      signIn?: boolean;
      /** With `signIn`: sign the CLI out of the organization it is in first. */
      switchAccount?: boolean;
    } = {}): Promise<LicenceRenewal> => {
      const signInNow = async () => {
        const account = await invokeDesktop<{
          signedIn: boolean;
          alreadySignedIn?: boolean;
        }>("licence_sign_in", switchAccount ? { switchAccount: true } : {});
        if (!account.signedIn) throw new Error("not signed in");
        // Asked to switch, and the CLI kept the sign-in it had: renewing would be refused again.
        if (switchAccount && account.alreadySignedIn)
          throw new Error("not signed out");
      };
      const renew = () =>
        invokeDesktop<{
          outcome: string;
          reason?: string | null;
          licenceOrganization?: string;
          signedInOrganization?: string;
        }>("renew_licence", accepted ? { acceptedEulaVersion: accepted } : {});
      if (signIn) await signInNow();
      let report = await renew();
      // Every call here is the person's own press (Renew, Accept and renew), so a sign-in that has
      // ended is signed in again at once and the renewal carries on, acceptance and all: one press,
      // as a signed-in app re-authenticates and carries on. The CopilotKit sign-in made at setup
      // lasts 30 days, as the licence does, so this is the usual case on the day it ends.
      if (report.reason === "authentication-required" && !signIn) {
        await signInNow();
        report = await renew();
      }
      if (report.outcome === "completed") return { step: "renewed" };
      if (report.reason === "authentication-required")
        return { step: "sign-in" };
      // The desktop app sends no renewal for another organization's license (`other-organization`),
      // and reads a refused one as its own reason (`licence-unverified`, a Mac on 1.2.23). Renew
      // again would be refused again: the step is the sign-in to the license's organization where
      // the two names differ, and getting help where they don't.
      if (
        report.reason === "other-organization" ||
        report.reason === "licence-unverified"
      ) {
        const { licenceOrganization, signedInOrganization } = report;
        return licenceOrganization &&
          signedInOrganization &&
          licenceOrganization !== signedInOrganization
          ? {
              step: "other-organization",
              licenceOrganization,
              signedInOrganization,
              again: Boolean(signIn && switchAccount),
            }
          : { step: "get-help" };
      }
      if (report.reason === "eula-acceptance-required") {
        const terms = await invokeDesktop<{
          status: string;
          url?: string;
          version?: string;
        }>("licence_terms");
        if (terms.status === "required" && terms.url && terms.version)
          return { step: "agreement", url: terms.url, version: terms.version };
        // Signed out between the two questions: the sign-in comes first.
        if (terms.status === "signed-out") return { step: "sign-in" };
      }
      throw new Error(report.reason ?? report.outcome);
    },
    onSuccess: (renewal) => {
      if (renewal.step !== "renewed") return;
      // The desktop app forgets the old license once renewed, and reads the new one at its next
      // status: until then there is nothing to warn of.
      queryClient.setQueryData(desktopKeys.licence, null);
    },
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
