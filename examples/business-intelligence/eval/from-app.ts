/**
 * Packages as OpenBot's web app has them installed (app/node_modules), and CopilotKit's runtime as
 * the repository root has it. This example is not a workspace of its own, so a bare import from here
 * would find neither; resolving from the app means one React, one CopilotKit and one AG-UI client,
 * the app's own, for the app code the capture runs.
 */
import { dirname, join } from "node:path";

export const REPO = join(import.meta.dir, "..", "..", "..");
const APP = join(REPO, "app");

/** `import(name)` as the app would resolve it. */
export function fromApp<T>(name: string): Promise<T> {
  return import(Bun.resolveSync(name, APP)) as Promise<T>;
}

/**
 * `import(name)` as CopilotKit's runtime resolves it: its own `@ag-ui/client`, so a middleware and the
 * agent it wraps share one copy of the AG-UI classes.
 */
export function fromRuntime<T>(name: string): Promise<T> {
  const runtime = Bun.resolveSync("@copilotkit/runtime/v2", REPO);
  return import(Bun.resolveSync(name, dirname(runtime))) as Promise<T>;
}
