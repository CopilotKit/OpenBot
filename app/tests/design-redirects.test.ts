import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

// It reads the app's source tree: bun's 5 s default is too close.
setDefaultTimeout(15_000);

/**
 * NO PAGE SENDS ITSELF AWAY ON A DESIGN ANSWER THAT ISN'T IN YET.
 *
 * Seen on staging: every page only the new design has (Every Bot, Account access, Billing, Estimate,
 * Invoices, Monthly spend, Invite, a member's page, a kind of update, Usage's tokens) opened from a
 * link or a reload landed on the page above it. Each decided `if (!drawn) return <Navigate ...>` on
 * `useRedesignDrawn()` (the mark on `<html>`, put on after the page drew) or could have on
 * `useRedesign()` (false while the server's answer is on its way): both say "no" before the answer
 * is in, so the page left before it knew.
 *
 * This fails any `<Navigate>` or `redirect(...)` decided from `useRedesignDrawn()` or
 * `useRedesign()`, in every file under app/src, so a new page can't bring the race back.
 *
 * A page decides where to go on `useRedesignAnswer()` (lib/deployment/queries.ts), which is
 * undefined until the server answers, or in its route's `beforeLoad` on `redesignOffered`, as the
 * router's guides decide on auth and flags (tanstack.com/router/latest/docs/framework/react/guide/
 * authenticated-routes). Drawing differently on them stays allowed: only leaving as the page draws is
 * a decision that can't wait.
 */

const SRC = join(import.meta.dir, "..", "src");

/** The hooks that say "no" while the answer is on its way. */
const EARLY = /\buseRedesign(?:Drawn)?\(\)/;

/** Every `.ts`/`.tsx` file under a directory, tests and generated code aside. */
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) &&
      !/\.test\.tsx?$/.test(entry.name) &&
      !entry.name.endsWith(".gen.ts")
      ? [path]
      : [];
  });
}

/**
 * The places in one file's source where it leaves on an early answer: an `if (...)` or a ternary
 * whose condition names a variable set from `useRedesignDrawn()` or `useRedesign()` (or the call
 * itself), followed by a `<Navigate`, a `navigate(` or a `redirect(`.
 */
export function leavesOnEarlyAnswer(source: string): string[] {
  const names = [
    ...source.matchAll(
      /\b(?:const|let)\s+(\w+)\s*=\s*useRedesign(?:Drawn)?\(\)/g,
    ),
  ].map((match) => match[1] as string);
  const early = (condition: string) =>
    EARLY.test(condition) ||
    names.some((name) => new RegExp(`\\b${name}\\b`).test(condition));
  /*
   * What a page does as it draws or loads: a `<Navigate>`, or a `redirect(...)`. A `navigate(...)`
   * in a press's handler is left alone: the person pressed on a page already drawn, so the answer is
   * in (Artifacts' and an app's "turn off", each a page in the new design and a dialog in today's).
   */
  const leaving = String.raw`(?:<Navigate\b|\bredirect\()`;
  const found: string[] = [];
  // `if (cond) return <Navigate ...` and `if (cond) navigate(...)` / `throw redirect(...)`.
  for (const match of source.matchAll(
    new RegExp(
      String.raw`if\s*\(([^{};]*?)\)\s*(?:\{\s*)?(?:return|void|throw|await)?\s*\(?\s*${leaving}`,
      "g",
    ),
  ))
    if (early(match[1] as string)) found.push(match[0].replace(/\s+/g, " "));
  // `cond ? <Page /> : <Navigate ...` and `cond ? <Navigate ... : <Page />`.
  for (const match of source.matchAll(
    new RegExp(
      String.raw`([\w.!()&| ]+)\?\s*(?:[^:;]{0,200}:\s*)?\(?\s*${leaving}`,
      "g",
    ),
  ))
    if (early(match[1] as string)) found.push(match[0].replace(/\s+/g, " "));
  return found;
}

describe("a page leaves on the design's answer only once it is in", () => {
  test("the rule catches the redirects staging found", () => {
    // The Billing page's lines as they were (components/org-pages/billing-page.tsx).
    expect(
      leavesOnEarlyAnswer(`
  const drawn = useRedesignDrawn();
  const plan = usePlan();
  if (!drawn) return <Navigate replace to="/settings/organization" />;`),
    ).toHaveLength(1);
    // Monthly spend's, spread over two lines.
    expect(
      leavesOnEarlyAnswer(`
  const drawn = useRedesignDrawn();
  if (!drawn)
    return <Navigate params={{ botId }} replace to="/bot-admin/$botId" />;`),
    ).toHaveLength(1);
    // On the server's answer read too early, as a ternary.
    expect(
      leavesOnEarlyAnswer(`
  const redesign = useRedesign();
  return redesign ? <Page /> : <Navigate replace to="/settings" />;`),
    ).toHaveLength(1);
    // Decided once the answer is in, and drawing differently on the mark: both fine.
    expect(
      leavesOnEarlyAnswer(`
  const redesign = useRedesignAnswer();
  const drawn = useRedesignDrawn();
  if (redesign === undefined) return null;
  if (!redesign) return <Navigate replace to="/settings" />;
  return drawn ? <New /> : <Today />;`),
    ).toEqual([]);
  });

  test("no file under app/src leaves on an answer that isn't in yet", () => {
    const found = sources(SRC).flatMap((file) =>
      leavesOnEarlyAnswer(readFileSync(file, "utf8")).map(
        (line) => `${relative(SRC, file)}: ${line}`,
      ),
    );
    expect(found).toEqual([]);
  });
});
