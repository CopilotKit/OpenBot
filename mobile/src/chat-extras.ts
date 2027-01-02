import { useMutation, useQueryClient } from "@tanstack/react-query";
import { File } from "expo-file-system";
import { useCallback, useRef, useState } from "react";
import { ME, ORGANIZATION_ID } from "./api";
import {
  deleteAttachment,
  uploadConversationAttachment,
} from "./api/generated/conversations/conversations";
import {
  getModelChoice,
  replaceModelChoice,
} from "./api/generated/models/models";
import { chatModelOptions } from "./chat-model";
import type { AttachFrom, ComposerFile, ComposerModels } from "./components";
import type { HeldFile, LocalFile } from "./hold-files";
import { pickFiles } from "./pick-files";
import { queries } from "./queries";
import { pressSaid } from "./unsent";
import { useLoad } from "./use-load";

/**
 * Files for the next message in a chat, as the web app's message box holds them: each one uploads
 * as soon as it is picked, and the server holds it for the person's next message there. The message
 * names none of them: where the server says `attachmentsSentWithMessage`, it sends what it holds
 * with the message, and only then is attaching offered (held-files.ts). Send waits while one is
 * still uploading, since the server holds a file only once it is up. Removing one takes it back off
 * the server.
 */
export function useChatFiles(channelId: string) {
  const [files, setFiles] = useState<
    (ComposerFile & { id?: string; uri: string })[]
  >([]);
  const [error, setError] = useState("");

  // A plain function, made again on each render: it reads the files held now, through pickFiles.
  async function attach(from: AttachFrom) {
    setError("");
    let picked: LocalFile[];
    try {
      picked = await pickFiles(from, files.length);
    } catch (failure) {
      setError(pressSaid(failure, "Couldn't open your files. Try again."));
      return;
    }
    for (const file of picked) {
      const key = file.key;
      setFiles((now) => [
        ...now,
        {
          key,
          uri: file.uri,
          name: file.name,
          image: file.image,
          preview: file.image ? file.uri : undefined,
          uploading: true,
        },
      ]);
      try {
        // Expo's fetch sends a file it can read as a Blob: expo-file-system's File, at the picked file's address.
        const held = await uploadConversationAttachment(
          ORGANIZATION_ID,
          channelId,
          { file: new File(file.uri) },
        );
        setFiles((now) =>
          now.map((item) =>
            item.key === key
              ? { ...item, id: held.id, uploading: false }
              : item,
          ),
        );
      } catch (failure) {
        setFiles((now) => now.filter((item) => item.key !== key));
        setError(
          pressSaid(failure, `Couldn't attach ${file.name}. Try again.`),
        );
      }
    }
  }

  const remove = useCallback(
    (key: string) => {
      const file = files.find((item) => item.key === key);
      setFiles((now) => now.filter((item) => item.key !== key));
      if (file?.id)
        void deleteAttachment(ORGANIZATION_ID, file.id).catch(() => {});
    },
    [files],
  );

  /** After a message went: the server sent what it held with it. */
  const sent = useCallback(() => setFiles([]), []);

  /** The files as held in this chat, for a message that goes elsewhere to take them along (hold-files.ts). */
  const held = (): HeldFile[] =>
    files.map(({ key, uri, name, image, id }) => ({
      key,
      uri,
      name,
      image,
      ...(id ? { held: { conversationId: channelId, id } } : {}),
    }));

  return { files, attach, remove, sent, held, error };
}

/** The message box's model picker, and what the conversation needs around it. */
export type ChatModel = ComposerModels & {
  /** Waits for a choice still saving; throws when it failed, and the message should not go. */
  settled: () => Promise<void>;
  /** The failed save's notice goes: the person has moved on. */
  clearError: () => void;
};

/**
 * The model a chat's replies run on, and the choice of another, as the web app's message box offers
 * it: shown only when the catalogue has something to pick. The choice is the person's, for this
 * chat, on every device.
 */
export function useChatModel(
  channelId: string,
  enabled: boolean,
): ChatModel | undefined {
  const client = useQueryClient();
  // This chat's list: only the models its Bot allows, where Bot Admin narrows it.
  const catalogue = useLoad(queries.modelCatalogue(channelId), enabled);
  const choosable = Boolean(catalogue.data?.choosable);
  const queryKey = ["models", "choice", channelId];
  const choice = useLoad(
    {
      queryKey,
      queryFn: () => getModelChoice(ORGANIZATION_ID, ME, channelId),
    },
    enabled && choosable,
  );
  const save = useMutation({
    mutationFn: async (input: Parameters<typeof replaceModelChoice>[3]) => {
      const saved = await replaceModelChoice(
        ORGANIZATION_ID,
        ME,
        channelId,
        input,
      );
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, saved);
    },
  });
  // The save on its way, so a message sent meanwhile waits for it and runs on what was picked.
  const pending = useRef<Promise<unknown> | null>(null);
  if (!catalogue.data || !choosable) return undefined;
  return {
    ...chatModelOptions(
      catalogue.data,
      choice.data ?? { model: null, effort: null },
    ),
    disabled: !choice.data || save.isPending,
    saving: save.isPending,
    // A save that failed is the conversation's news until the person picks again, opens the picker or sends.
    error: save.error
      ? pressSaid(save.error, "Couldn't change the model. Try again.")
      : undefined,
    // A choice that couldn't be read is the picker's own: it says so there, and opening it reads again.
    readError: choice.data ? undefined : choice.error,
    onOpen: () => {
      save.reset();
      if (!choice.data) void choice.refresh();
    },
    onPick: (input) => {
      if (!choice.data || save.isPending) return;
      const saving = save.mutateAsync(input);
      pending.current = saving;
      const done = () => {
        if (pending.current === saving) pending.current = null;
      };
      void saving.then(done, done);
    },
    settled: async () => {
      await pending.current;
    },
    clearError: () => save.reset(),
  };
}
