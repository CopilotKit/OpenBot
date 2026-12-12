/**
 * Reads, live, every vendor doc a step in another product's screens rests on (shared/outside-steps.ts)
 * and fails when a doc no longer says what the step quotes from it: the vendor moved or renamed the
 * place, and the step OpenBot shows may be wrong now.
 *
 * FOUND IN USE (12 Dec 2026): the ChatGPT sign-in named a section and a switch OpenAI's docs never
 * named, and nobody noticed until a person couldn't find them. This runs daily in the model
 * lifecycle check's job (.github/workflows/model-lifecycle.yml), which posts to #staging-alerts when
 * it fails. Docs only: no provider API, no key.
 *
 *   bun scripts/outside-steps.ts [--alert <file>]
 */
import { writeFileSync } from "node:fs";
import { OUTSIDE_STEPS, type OutsideStep } from "../shared/outside-steps";
import { fetchWithRetry } from "./fetch-retry";

/** A page's text, with tags, entities and runs of white space flattened, for finding a quote in. */
export function pageText(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#x27;|&#39;|&rsquo;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ");
}

/** Whether a page says the quote, in its text or (for an address) in its markup. */
export function pageSays(html: string, quote: string): boolean {
  const flat = (text: string) => text.replace(/\s+/g, " ").toLowerCase();
  return (
    flat(pageText(html)).includes(flat(quote)) || html.includes(quote.trim())
  );
}

/** Every doc that no longer says its quote, as one line each. */
export async function staleDocs(
  steps: Record<string, OutsideStep> = OUTSIDE_STEPS,
  fetchPage: (url: string) => Promise<string> = async (url) => {
    // Through the one bounded retry CI scripts send outside requests through: a blip isn't a stale doc.
    const response = await fetchWithRetry(
      url,
      {
        headers: { "user-agent": "Mozilla/5.0 (OpenBot docs check)" },
        redirect: "follow",
      },
      { tries: 3, timeoutMs: 30_000 },
    );
    if (!response.ok) throw new Error(`${url} answered ${response.status}`);
    return response.text();
  },
): Promise<string[]> {
  const stale: string[] = [];
  for (const [id, step] of Object.entries(steps))
    for (const doc of step.docs) {
      try {
        if (!pageSays(await fetchPage(doc.url), doc.quote))
          stale.push(`${id}: ${doc.url} no longer says "${doc.quote}"`);
      } catch (error) {
        stale.push(`${id}: ${doc.url} could not be read (${String(error)})`);
      }
    }
  return stale;
}

if (import.meta.main) {
  const alertAt = process.argv.indexOf("--alert");
  const stale = await staleDocs();
  if (stale.length === 0) {
    console.log("Every step in another product's screens matches its docs.");
    process.exit(0);
  }
  for (const line of stale) console.error(line);
  if (alertAt > 0 && process.argv[alertAt + 1])
    writeFileSync(
      process.argv[alertAt + 1] as string,
      `A step OpenBot gives in another product's screens no longer matches that product's docs (shared/outside-steps.ts): ${stale.join("; ")}`,
    );
  process.exit(1);
}
