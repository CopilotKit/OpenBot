/**
 * "Share details": the phone's share sheet with ./error-details.ts's report in it. The sheet has Copy, and Slack or
 * Mail where the phone has them, so a person can send it where we'll see it. React Native's own Share, so it needs
 * no new native module and reaches installed apps in an update.
 */
import Constants from "expo-constants";
import * as Device from "expo-device";
import { useGlobalSearchParams, usePathname } from "expo-router";
import * as Updates from "expo-updates";
import { useCallback } from "react";
import { Platform, Share } from "react-native";
import { serverUrl } from "./auth";
import { type DetailsContext, detailsText } from "./error-details";
import { RELEASE } from "./release";

/** The report about `error` (or none, for a problem that showed no error), with what the phone knows now. */
export function details(error: string | undefined, context: DetailsContext) {
  return detailsText(error, context, {
    release: RELEASE,
    appVersion: Constants.nativeAppVersion,
    build: Constants.nativeBuildVersion,
    updateId: Updates.isEmbeddedLaunch ? null : Updates.updateId,
    os: Platform.OS,
    osVersion: Platform.Version,
    device: Device.modelName,
    server: serverUrl,
    at: new Date(),
  });
}

/** Shares the report from the screen it is pressed on, with that screen's ids. */
export function useShareDetails() {
  const screen = usePathname();
  const params = useGlobalSearchParams();
  return useCallback(
    (error?: string, about: Pick<DetailsContext, "runId" | "messageId"> = {}) =>
      void Share.share({
        message: details(error, { screen, params, ...about }),
      }).catch(() => {}),
    [screen, params],
  );
}
