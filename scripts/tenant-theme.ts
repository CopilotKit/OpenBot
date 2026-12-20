import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { TOKENS } from "../tokens/src/scheme";

const approvedVariables = new Set([
  ...TOKENS.map((token) => `--${token}`),
  "--radius",
]);

/** Keep tenant CSS limited to the documented token overrides. */
export function validateTenantTheme(rawCss: string): void {
  const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, " ");
  // Escapes and strings can disguise URLs or at-rules. Token values need neither.
  if (/[@\\"']|url\s*\(/i.test(css)) {
    throw new Error(
      "Tenant theme must not contain imports, URLs, strings or escapes",
    );
  }
  const rule = /(:root|\.dark)\s*\{([^{}]*)\}/g;
  const blocks = [...css.matchAll(rule)];
  if (!blocks.length || css.replace(rule, "").trim()) {
    throw new Error("Tenant theme may only define :root and .dark blocks");
  }
  for (const [, , body] of blocks) {
    for (const declaration of body.split(";")) {
      if (!declaration.trim()) continue;
      const separator = declaration.indexOf(":");
      const variable = declaration.slice(0, separator).trim();
      if (
        separator < 1 ||
        !declaration.slice(separator + 1).trim() ||
        !approvedVariables.has(variable)
      ) {
        throw new Error(
          `Tenant theme variable ${variable} is not an approved theme variable`,
        );
      }
    }
  }
}

export async function readTenantTheme(
  directory: string,
  stylesheet: string,
): Promise<string> {
  const root = await realpath(directory);
  const candidate = resolve(root, stylesheet);
  function checkPath(path: string) {
    const within = relative(root, path);
    if (
      !within ||
      within === ".." ||
      within.startsWith(`..${sep}`) ||
      isAbsolute(within)
    ) {
      throw new Error(
        "skin.stylesheet must name a file inside the tenant package",
      );
    }
  }
  checkPath(candidate);
  const path = await realpath(candidate);
  checkPath(path);
  const css = await readFile(path, "utf8");
  validateTenantTheme(css);
  return css;
}
