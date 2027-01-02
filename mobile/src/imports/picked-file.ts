import * as DocumentPicker from "expo-document-picker";
import { File } from "expo-file-system";
import { EXPORT_TYPES } from "./sources";
import type { ExportFile } from "./upload";

/**
 * Picking the export with the phone's own document picker (Files on iOS, the system picker on Android), offering zip
 * files only, as Apple's guidelines ask of a picker opened for one kind of file. The picked file is read a part at a
 * time from where the picker put it (expo-file-system's FileHandle), so a large export is never in memory whole.
 */

/** The export the person picked, or null when they closed the picker. */
export async function pickExport(): Promise<ExportFile | null> {
  const result = await DocumentPicker.getDocumentAsync({
    type: [...EXPORT_TYPES],
    multiple: false,
    copyToCacheDirectory: true,
  });
  if (result.canceled) return null;
  const asset = result.assets[0];
  if (!asset) return null;
  const file = new File(asset.uri);
  return {
    name: asset.name,
    size: asset.size ?? file.size,
    read: async (start, end) => {
      const handle = file.open();
      try {
        handle.offset = start;
        return await handle.readBytes(end - start);
      } finally {
        handle.close();
      }
    },
  };
}
