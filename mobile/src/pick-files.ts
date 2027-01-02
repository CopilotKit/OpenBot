import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import type { AttachFrom } from "./components/composer";
import type { LocalFile } from "./hold-files";

/** The most files one message takes (the API's limit). */
export const MOST_FILES = 8;

/** What the person is told when the message already has as many files as it takes. */
export const TOO_MANY_FILES = `A message takes up to ${MOST_FILES} files.`;

/**
 * The phone's own pickers, for a file to go with the next message: its photo library, or its files. Every message box
 * that attaches picks through here (the chat's, Home's), so a file reads the same wherever it was picked. `have` is how
 * many files the message holds already: the pickers offer only the room left, and a photo the phone names by a random
 * id reads as "Photo" and its place. An empty answer is a pick the person cancelled.
 */
export async function pickFiles(
  from: AttachFrom,
  have: number,
): Promise<LocalFile[]> {
  const room = MOST_FILES - have;
  if (room <= 0) throw new Error(TOO_MANY_FILES);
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
      key: `${asset.uri}#${Math.random()}`,
      uri: asset.uri,
      // iOS names a picked photo by a random id; it reads as "Photo" on the chip.
      name:
        asset.fileName && !/^[0-9A-F-]{36}/i.test(asset.fileName)
          ? asset.fileName
          : `Photo ${have + index + 1}`,
      image: true,
    }));
  }
  const result = await DocumentPicker.getDocumentAsync({
    multiple: true,
    copyToCacheDirectory: true,
  });
  if (result.canceled) return [];
  return result.assets.slice(0, room).map((asset) => ({
    key: `${asset.uri}#${Math.random()}`,
    uri: asset.uri,
    name: asset.name,
    image: Boolean(asset.mimeType?.startsWith("image/")),
  }));
}
