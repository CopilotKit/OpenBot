import { PROVIDER_BRANDS } from "./ai-provider-brands";

/**
 * What a model is called where a person picks it, for an id no listing names: one that the provider
 * stopped listing (a model it retired), or one a run names that the catalogue doesn't offer.
 *
 * The model picker shows the label the server's catalogue gives each model. Anthropic and Google
 * publish display names, which the catalogue passes on; OpenAI publishes none, so the catalogue
 * spells its ids out by this rule (`gpt-5.4-mini` is GPT-5.4 Mini). So that a model reads the same
 * everywhere, whether a listing still names it or not, this is the one rule, shared:
 *
 * - OpenAI: `gpt-6.1-terra` is GPT-6.1 Terra. A dated snapshot is its model's name with the date
 *   after it (`gpt-4.1-2025-04-14` is GPT-4.1 (2025-04-14)). The o-series keep OpenAI's own spelling
 *   (`o3`, `o4-mini`).
 * - Claude: Anthropic's ids name the model in a fixed shape, read as its display name:
 *   `claude-opus-4-8` is Claude Opus 4.8, `claude-opus-5` Claude Opus 5, a date, a version and a
 *   provider's prefix left off (`us.anthropic.claude-opus-4-8-v1:0`).
 * - Anything else, a gateway's own namespaced names included, is shown as it is: that is the name
 *   its operator chose.
 */
export function modelLabel(id: string): string {
  return claudeLabel(id) ?? openAiLabel(id) ?? id;
}

/** OpenAI's ids, spelled out. Null for any other id. */
function openAiLabel(id: string): string | null {
  const dated = /^(.+)-(\d{4}-\d{2}-\d{2})$/.exec(id);
  if (dated?.[1] && /^(gpt-|o\d)/i.test(dated[1]))
    return `${modelLabel(dated[1])} (${dated[2]})`;
  const match = /^gpt-([^-]+)((?:-[a-z0-9.]+)*)$/i.exec(id);
  if (!match) return null;
  const rest = (match[2] ?? "")
    .split("-")
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1));
  return [`GPT-${match[1]}`, ...rest].join(" ");
}

/** The family names Anthropic gives its models, as a person reads them. */
const CLAUDE_FAMILIES: Record<string, string> = {
  opus: "Opus",
  sonnet: "Sonnet",
  haiku: "Haiku",
  fable: "Fable",
  mythos: "Mythos",
};

/** Claude's ids, as Anthropic's display names. Null for any other id. */
function claudeLabel(id: string): string | null {
  const bare = id.split("/").at(-1) ?? id;
  const claude =
    /(?:^|[.:])claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(?:-v\d+(?::\d+)?)?$/.exec(
      bare,
    );
  const family = claude ? CLAUDE_FAMILIES[claude[1] ?? ""] : undefined;
  if (!claude || !family) return null;
  return `Claude ${family} ${claude[2]}${claude[3] ? `.${claude[3]}` : ""}`;
}

/**
 * Who makes a model, by name, where its id says so: OpenAI for `gpt-` and the o-series, Anthropic
 * for `claude-`, Google for `gemini-`. Null where the id doesn't say (a gateway's own name), so a
 * sentence about the maker is said without one rather than guessed. A provider's prefix
 * (`openai/gpt-5-mini`) is read past.
 */
export function modelMaker(id: string): string | null {
  const bare = (id.split("/").at(-1) ?? id).toLowerCase();
  if (/^(?:gpt-|chatgpt-|o\d)/.test(bare)) return PROVIDER_BRANDS.openai.name;
  if (/(?:^|[.:])claude-/.test(bare)) return PROVIDER_BRANDS.anthropic.name;
  // PROVIDER_BRANDS names Google's row "Google Gemini", for "Built with Google Gemini"; the company
  // that retires a model is Google.
  if (/^gemini-/.test(bare)) return "Google";
  return null;
}
