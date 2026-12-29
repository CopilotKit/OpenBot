import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import {
  createBotFolder,
  deleteBotFolder,
  placeBot,
  updateBotFolder,
} from "@/lib/api/generated/bot-folders/bot-folders";
import type {
  BotFolderSpace,
  UpdateBotFolderRequest,
} from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { inBackground } from "@/lib/in-background";
import {
  type BotFolderList,
  type BotFolderRecord,
  type BotPlaceRecord,
  botFolderKeys,
} from "./queries";

/** What a new folder is made with: its name, its place, and the folder it sits in (none: the top). */
export type BotFolderInput = {
  name: string;
  space: BotFolderSpace;
  parentId?: string | null;
};

/** Where a Bot is put: the place, and the folder in it, or null for the top of that place. */
export type BotPlaceInput = {
  botId: string;
  space: BotFolderSpace;
  folderId: string | null;
};

const FALLBACK = "Couldn't change your folders.";

const once = () => ({ "Idempotency-Key": idempotencyKey() });

/** The folders and places read again: counts and moved contents are the server's to say. */
function invalidateFolders(queryClient: QueryClient) {
  return queryClient.invalidateQueries({ queryKey: botFolderKeys.all });
}

/** One folder as the server answered it, put in the list (added when it is new). */
function putFolder(queryClient: QueryClient, folder: BotFolderRecord) {
  queryClient.setQueryData<BotFolderList>(botFolderKeys.folders(), (list) => {
    if (!list) return list;
    const known = list.folders.some((each) => each.id === folder.id);
    return {
      ...list,
      folders: known
        ? list.folders.map((each) => (each.id === folder.id ? folder : each))
        : [...list.folders, folder],
    };
  });
}

export function createBotFolderMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (input: BotFolderInput): Promise<BotFolderRecord> =>
      (
        await createBotFolder(
          organizationId(),
          {
            name: input.name,
            space: input.space,
            ...(input.parentId ? { parentId: input.parentId } : {}),
          },
          once(),
          { fallback: FALLBACK },
        )
      ).folder,
    onSuccess: (folder) => {
      putFolder(queryClient, folder);
      inBackground(invalidateFolders(queryClient));
    },
  });
}

/** A rename (`name`), a move (`parentId`, null for the top), or both. */
export function updateBotFolderMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      folderId: string;
      change: UpdateBotFolderRequest;
    }): Promise<BotFolderRecord> =>
      (
        await updateBotFolder(
          organizationId(),
          variables.folderId,
          variables.change,
          once(),
          { fallback: FALLBACK },
        )
      ).folder,
    onSuccess: (folder) => {
      putFolder(queryClient, folder);
      inBackground(invalidateFolders(queryClient));
    },
  });
}

/**
 * A folder deleted. Its Bots and folders move up into its parent on the server, which the answer (204)
 * doesn't carry, so the lists are read again before the press ends: the tree never draws the folder's
 * contents gone while they are only moving.
 */
export function deleteBotFolderMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (folderId: string): Promise<void> => {
      await deleteBotFolder(organizationId(), folderId, once(), {
        fallback: FALLBACK,
      });
    },
    onSuccess: () => invalidateFolders(queryClient),
  });
}

/** A Bot moved to a folder, or to the top of the Org library or of My bots. */
export function placeBotMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (input: BotPlaceInput): Promise<BotPlaceRecord> =>
      (
        await placeBot(
          organizationId(),
          input.botId,
          { space: input.space, folderId: input.folderId },
          once(),
          { fallback: "Couldn't move that Bot." },
        )
      ).place,
    onSuccess: (place) => {
      queryClient.setQueryData<BotPlaceRecord[]>(
        botFolderKeys.places(),
        (places) =>
          places && [
            ...places.filter((each) => each.botId !== place.botId),
            place,
          ],
      );
      inBackground(invalidateFolders(queryClient));
    },
  });
}
