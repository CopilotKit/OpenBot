/**
 * Shared modules imported the way they are written: `import spec from "./model-providers.json"`, and
 * `import { CONTEXT_ROOM } from "./model-call-policy"`.
 *
 * shared/model-providers.ts is the one rule every Bot in the box decides by (which provider, which
 * model, which OpenAI API), and shared/context-room.ts the one rule every engine makes room in a long
 * run by; this engine imports them rather than keeping copies that could drift. Bun and the bundlers
 * that load them elsewhere take a JSON import, and a relative import without its `.ts`, as they are
 * written. Node asks for an import attribute (`with { type: "json" }`) and for the file's extension,
 * and refuses the module without them. This resolve hook gives every `.json` import the attribute
 * Node asks for, and a relative import that names no extension the `.ts` file it means, so the shared
 * modules load unchanged.
 *
 * It has to be registered before Node resolves anything that reaches shared/model-providers.ts, and
 * a static import is resolved before any module body runs. So src/main.ts imports this, then the
 * engine dynamically; the tests load it with `node --import` (package.json). Synchronous hooks
 * (`module.registerHooks`, Node 22.15+) apply to every import resolved after they are registered.
 */
import { type ResolveHookSync, registerHooks } from "node:module";

/** This engine's own package, whose node_modules a shared module's packages are found in. */
const ENGINE = new URL("../package.json", import.meta.url).href;

/** A relative import that names no extension: `./model-call-policy`, not `./x.ts` or `./x.json`. */
function extensionless(specifier: string): boolean {
  if (!specifier.startsWith("./") && !specifier.startsWith("../")) return false;
  const last = specifier.slice(specifier.lastIndexOf("/") + 1);
  return !last.includes(".");
}

/** A package by name: `@copilotkit/aimock`, not `./x`, `/x` or `node:x`. */
function isPackage(specifier: string): boolean {
  return !/^(\.{1,2}\/|\/|node:|file:)/.test(specifier);
}

/**
 * And a shared module's import of a package: shared/ sits beside this engine, not inside it, so
 * Node, looking up from shared/, misses the engine's node_modules. A package Node can't find from
 * where it was asked is asked again from this engine. The shared modules the image ships import no
 * package; the tests' shared helper does (`@copilotkit/aimock` in shared/aimock-recorded.ts), and
 * finds it in this engine's own install.
 */
const resolveShared: ResolveHookSync = (specifier, context, nextResolve) => {
  try {
    return nextResolve(specifier, context);
  } catch (error) {
    if ((error as { code?: unknown }).code !== "ERR_MODULE_NOT_FOUND")
      throw error;
    if (extensionless(specifier))
      return nextResolve(`${specifier}.ts`, context);
    if (isPackage(specifier) && context.parentURL !== ENGINE)
      return nextResolve(specifier, { ...context, parentURL: ENGINE });
    throw error;
  }
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = resolveShared(specifier, context, nextResolve);
    if (!resolved.url.endsWith(".json")) return resolved;
    return {
      ...resolved,
      format: "json",
      importAttributes: { ...context.importAttributes, type: "json" },
    };
  },
});
