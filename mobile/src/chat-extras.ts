import { useMutation, useQueryClient } from "@tanstack/react-query";
import * as DocumentPicker from "expo-document-picker";
import { File } from "expo-file-system";
import * as ImagePicker from "expo-image-picker";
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
import { queries } from "./queries";
import { useLoad } from "./use-load";

/** The most files one message takes (the API's limit). */
const MOST_FILES = 8;

/** A file the person picked, as the phone hands it over. */
type Picked = { uri: string; name: string; mimeType: string; image: boolean };

/**
 * Files for the next message in a chat, as the web app's message box holds them: each one uploads
 * as soon as it is picked, and the server holds it for the person's next message there. The message
 * names none of them: where the server says `attachmentsSentWithMessage`, it sends what it holds
 * with the message, and only then is attaching offered (held-files.ts). Send waits while one is
 * still uploading, since the server holds a file only once it is up. Removing one takes it back off
 * the server.
 */
export function useChatFiles(channelId: string) {
  const [files, setFiles] = useState<(ComposerFile & { id?: string })[]>([]);
  const [error, setError] = useState("");

  async function pick(from: AttachFrom): Promise<Picked[]> {
    const room = MOST_FILES - files.length;
    if (room <= 0) {
      setError(`A message takes up to ${MOST_FILES} files.`);
      return [];
    }
    if (from === "photos") {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images"],
        allowsMultipleSelection: true,
        selectionLimit: room,
        quality: 0.85,
        /*
         * A camera photo is HEIC on an iPhone, a type OpenBot does not take (the server refuses it,
         * as Claude's and OpenAI's APIs do). Since expo-image-picker 17 the picker hands the photo over as it is stored
         * (`.current`); asking for the most compatible representation has iOS give a JPEG instead,
         * as the web app's file input gets from Safari. Android ignores it.
         */
        preferredAssetRepresentationMode:
          ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
      });
      if (result.canceled) return [];
      return result.assets.map((asset, index) => ({
        uri: asset.uri,
        // iOS names a picked photo by a random id; it reads as "Photo" on the chip.
        name:
          asset.fileName && !/^[0-9A-F-]{36}/i.test(asset.fileName)
            ? asset.fileName
            : `Photo ${files.length + index + 1}`,
        mimeType: asset.mimeType || "image/jpeg",
        image: true,
      }));
    }
    const result = await DocumentPicker.getDocumentAsync({
      multiple: true,
      copyToCacheDirectory: true,
    });
    if (result.canceled) return [];
    return result.assets.slice(0, room).map((asset) => ({
      uri: asset.uri,
      name: asset.name,
      mimeType: asset.mimeType || "application/octet-stream",
      image: Boolean(asset.mimeType?.startsWith("image/")),
    }));
  }

  // A plain function, made again on each render: it reads the files held now, through pick.
  async function attach(from: AttachFrom) {
    setError("");
    let picked: Picked[];
    try {
      picked = await pick(from);
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Couldn't open your files. Try again.",
      );
      return;
    }
    for (const file of picked) {
      const key = `${file.uri}#${Math.random()}`;
      setFiles((now) => [
        ...now,
        {
          key,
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
          failure instanceof Error
            ? failure.message
            : `Couldn't attach ${file.name}. Try again.`,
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

  return { files, attach, remove, sent, error };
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
    error: save.error?.message,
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
