/**
 * "Share details": the phone's share sheet with ./error-details.ts's report in it. The sheet has Copy, and Slack or
 * Mail where the phone has them, so a person can send it where we'll see it. React Native's own Share. The store's
 * version and build come from expo-application, a native module, so this ships with a store build, not an update.
 */
import * as Application from "expo-application";
import * as Device from "expo-device";
import { useGlobalSearchParams, usePathname } from "expo-router";
import * as Updates from "expo-updates";
import { useCallback } from "react";
import { Platform, Share } from "react-native";
import { serverUrl } from "./auth";
import { type DetailsContext, detailsText, versionLine } from "./error-details";
import { RELEASE } from "./release";

/**
 * The release and the store's version and build, as the phone knows them: what a report says and Account shows.
 *
 * The store's version and build are read from the installed app itself (expo-application, Info.plist's
 * CFBundleShortVersionString and CFBundleVersion, Android's versionName and versionCode). They were read from
 * expo-constants' `nativeAppVersion` and `nativeBuildVersion`, which SDK 58's expo-constants no longer has: both
 * were undefined, so no report ever carried the build, and TypeScript didn't say, because Constants takes any key.
 */
function installed() {
  return {
    release: RELEASE,
    appVersion: Application.nativeApplicationVersion,
    build: Application.nativeBuildVersion,
  };
}

/** Which OpenBot Mobile this is, as Account shows it at its foot (`versionLine`). */
export const VERSION_LINE = versionLine(installed());

/** The report about `error` (or none, for a problem that showed no error), with what the phone knows now. */
export function details(error: string | undefined, context: DetailsContext) {
  return detailsText(error, context, {
    ...installed(),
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
