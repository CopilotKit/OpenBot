import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { mergeConfig, type Plugin } from "vite";
import app from "../vite.config";

/** One built script, as Rolldown made it: what it holds and what it imports as it loads. */
export type BuiltChunk = {
  fileName: string;
  isEntry: boolean;
  facadeModuleId: string | null;
  moduleIds: string[];
  imports: string[];
  bytes: number;
};

/** The file, in the build's folder, that lists every built script (first-screen-requests.test.ts). */
export const CHUNK_MAP = "chunk-map.json";

/**
 * The app's own build, plus a list of the scripts it made. Vite's manifest can't say which script
 * holds a route once a group puts it in a shared chunk: the route no longer has an entry of its own.
 */
function chunkMap(): Plugin {
  let chunks: BuiltChunk[] = [];
  return {
    name: "openbot-chunk-map",
    apply: "build",
    generateBundle(_options, bundle) {
      chunks = Object.values(bundle).flatMap((output) =>
        output.type === "chunk"
          ? [
              {
                fileName: output.fileName,
                isEntry: output.isEntry,
                facadeModuleId: output.facadeModuleId,
                moduleIds: [...output.moduleIds],
                imports: [...output.imports],
                bytes: Buffer.byteLength(output.code),
              },
            ]
          : [],
      );
    },
    writeBundle(options) {
      writeFileSync(
        join(options.dir ?? "dist", CHUNK_MAP),
        JSON.stringify(chunks),
      );
    },
  };
}

export default mergeConfig(app, { plugins: [chunkMap()] });
