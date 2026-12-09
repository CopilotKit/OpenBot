import { router } from "expo-router";
import { everyPage, ORGANIZATION_ID } from "./api";
import {
  createAppAccessRequest,
  listAppAccessRequests,
} from "./api/generated/app-access-requests/app-access-requests";
import { createApp, listAppDirectory } from "./api/generated/apps/apps";
import type { DirectoryAppEntry } from "./api/generated/model";
import { connectAccount, type ReturnTo, slugOf } from "./connect-app";
import { PHONE_CONNECT } from "./phone-connect";

/**
 * The wider directory of apps (Composio's or Arcade's), as the web app's Connections search and Browse apps read it,
 * and one press on one of its apps (app/src/components/plugins/use-directory-press.ts), with the same requests.
 */

/** What a press on a directory app does: add and connect it, or ask an admin for it. */
export type PressMode = "connect" | "request";

/** Every directory app matching a search, as Connections' search reads it: all its pages, none already added. */
export async function searchDirectory(
  term: string,
): Promise<DirectoryAppEntry[]> {
  const entries = await everyPage(
    (page) =>
      listAppDirectory(ORGANIZATION_ID, {
        source: "directory",
        search: term,
        ...page,
      }),
    (page) => page.entries,
  );
  return entries.filter(
    (entry): entry is DirectoryAppEntry => entry.source === "directory",
  );
}

export {
  DIRECTORY_SEARCH_PAGE,
  directorySearch,
} from "./directory-search";

/** One page of the directory, for Browse apps, which reads the next as the list nears its end. */
export async function directoryPage(search: string, cursor?: string) {
  const page = await listAppDirectory(ORGANIZATION_ID, {
    source: "directory",
    limit: 50,
    ...(search ? { search } : {}),
    ...(cursor ? { cursor } : {}),
  });
  return {
    entries: page.entries.filter(
      (entry): entry is DirectoryAppEntry => entry.source === "directory",
    ),
    nextCursor: page.nextCursor,
    total: page.total,
  };
}

/** The directory apps the person already asked an admin for, by slug, so their rows say Requested. */
export async function requestedApps(): Promise<Set<string>> {
  const requests = await everyPage(
    (page) => listAppAccessRequests(ORGANIZATION_ID, page),
    (page) => page.appAccessRequests,
  );
  return new Set(
    requests
      .filter(
        (request) =>
          request.status === "pending" &&
          request.kind === "enable" &&
          request.botId === null,
      )
      .map((request) => request.appId),
  );
}

/**
 * One press on a directory app. Asking for it sends an access request. Connecting adds it (createApp), then: an app
 * that needs no account is done; one that takes a key opens its own screen for the key; one reached by signing in
 * opens its sign-in, which ends where `returnTo` says.
 */
export async function pressDirectory(
  entry: DirectoryAppEntry,
  mode: PressMode,
  returnTo: ReturnTo,
): Promise<void> {
  if (mode === "request") {
    await createAppAccessRequest(ORGANIZATION_ID, { appId: slugOf(entry.id) });
    return;
  }
  const added = await createApp(ORGANIZATION_ID, {
    from: "directory",
    directoryEntryId: entry.id,
  });
  if (entry.connectsWith === "nothing") return;
  const openIt = () =>
    router.push({
      pathname: "/connection",
      params: { appId: added.id, title: entry.title, connect: "key" },
    });
  if (entry.connectsWith === "key") {
    openIt();
    return;
  }
  const outcome = await connectAccount(added.id, { returnTo }, PHONE_CONNECT);
  if (outcome.kind === "failed") throw new Error(outcome.message);
  if (outcome.kind === "form") openIt();
}
