import type {
  Boundaries,
  BoundariesDraft,
  BoundariesInput,
  BoundaryRule,
  BoundaryRuleInput,
} from "@/lib/api/generated/model";
import type { RuleLabel } from "@/lib/computers/queries";

/**
 * A rule an administrator can start from, in words first and Cedar underneath.
 *
 * `cost` is what the rule also catches, or misses, that its name does not say. Each one is a real
 * edge of the rule as written, so it is shown before the rule is added rather than discovered from
 * the refusals it produces.
 */
export type RuleTemplate = RuleLabel & {
  /** The rule in Cedar, which is what a template adds now. */
  rule: string;
  cost: string;
  /**
   * The rule's CEL texts, the last one first: what it added before rules were written in Cedar, and
   * what it shipped with before that. A rule still stored as one of them keeps the template's name.
   */
  formerRules: string[];
};

/*
 * Text is compared in lower case in Cedar: OpenBot lowercases what an action names (a button's
 * label, a host, a command) before a rule reads it. So `like "*submit*"` also stops "Submit order",
 * as `contains()` did, and every literal here is lower case.
 */
export const RULE_TEMPLATES: RuleTemplate[] = [
  {
    name: "Never submit a form",
    description: "Stops a Bot pressing a submit button, or Enter while typing.",
    // The keypress clause names both tools that can press Enter: `computer_type` takes a `submit`
    // flag that presses it once the text is in. It asks for the activation the gateway reads from
    // the key, so Shift+Enter, `\n` and Space (which press a focused button) are refused as well.
    rule: `forbid (principal, action == OpenBot::Action::"activate", resource)
when {
  context.element.name like "*submit*" ||
  ["computer_key", "computer_type"].contains(context.tool.name)
};`,
    formerRules: [
      '(intent == "activate" && contains(element.name, "submit")) || ((tool.name == "computer_key" || tool.name == "computer_type") && intent == "activate")',
    ],
    cost: "Also stops the Bot pressing Enter or Space anywhere else. A form can submit from Enter in any field.",
  },
  {
    name: "Never type into a password field",
    description: "Stops a Bot typing into a field labelled as a password.",
    rule: `forbid (principal, action == OpenBot::Action::"type", resource)
when { context.element.name like "*password*" };`,
    formerRules: ['intent == "type" && contains(element.name, "password")'],
    cost: "A password box with a different label isn't covered. The rule matches the label.",
  },
  {
    name: "Stay off social media",
    description: "Stops a Bot opening Facebook or X.",
    // Each site, or a name ending in a dot and the site: `like "*x.com"` would also stop dropbox.com.
    rule: `forbid (principal, action == OpenBot::Action::"navigate", resource)
when {
  context.page.host == "facebook.com" ||
  context.page.host like "*.facebook.com" ||
  context.page.host == "x.com" ||
  context.page.host like "*.x.com"
};`,
    formerRules: [
      'intent == "navigate" && (page.host == "facebook.com" || matches(page.host, "[.]facebook[.]com$") || page.host == "x.com" || matches(page.host, "[.]x[.]com$"))',
      'intent == "navigate" && (contains(page.host, "facebook.com") || contains(page.host, "x.com"))',
    ],
    cost: "Only these two sites. A link that redirects there from elsewhere is allowed.",
  },
];

/** The rule that allows whatever no forbid rule stops: the default "Everything else". */
export const PERMIT_EVERYTHING = "permit (principal, action, resource);";

/** A rule's text with its spacing taken out, so two spellings of one rule compare equal. */
function squeezed(text: string): string {
  return text.replace(/\s+/g, "");
}

/** Whether `text` is a Cedar policy rather than CEL: a Cedar policy opens with its effect. */
export function isCedar(text: string): boolean {
  return /^\s*(?:forbid|permit)\b/.test(text);
}

/** The text that decides a rule now: its Cedar, or its CEL while it has none. */
export function ruleText(rule: BoundaryRule): string {
  return rule.cedar ?? rule.cel ?? "";
}

/**
 * Every rule, forbid and permit, in the admin's order.
 *
 * A server from before Cedar answers only the CEL lists. Their rules are read as records with no id
 * and no Cedar, so the screens still draw them; they are never marked to rewrite, since that server
 * has nothing to move them to.
 */
export function rulesOf(policy: Boundaries): BoundaryRule[] {
  if (policy.rules) return policy.rules;
  // Read once per answer, so a rule is the same record wherever the screens look it up.
  const read = legacyRules.get(policy);
  if (read) return read;
  const record = (
    effect: BoundaryRule["effect"],
    cel: string,
  ): BoundaryRule => ({
    id: "",
    effect,
    language: "cel",
    cedar: null,
    cel,
    name: policy.labels?.[cel]?.name || null,
    description: policy.labels?.[cel]?.description || null,
    english: null,
    englishFrom: null,
    conversion: null,
  });
  const rules = [
    ...policy.deny.map((cel) => record("forbid", cel)),
    ...policy.allow.map((cel) => record("permit", cel)),
  ];
  legacyRules.set(policy, rules);
  return rules;
}

/** The records read from an answer that had only the CEL lists, by that answer. */
const legacyRules = new WeakMap<Boundaries, BoundaryRule[]>();

/** The rules that stop something: the list on Boundaries. */
export function forbidRules(policy: Boundaries): BoundaryRule[] {
  return rulesOf(policy).filter((rule) => rule.effect === "forbid");
}

/** A rule OpenBot couldn't move to Cedar with the same result, which still decides in CEL. */
export function needsRewrite(rule: BoundaryRule): boolean {
  return rule.cedar === null && rule.conversion?.status === "needs_rewrite";
}

/** The address of a rule's own screen: its id, or its place in the list where it has none. */
export function ruleKey(rule: BoundaryRule, index: number): string {
  return rule.id || String(index);
}

/** The rule a screen's address names: by its id, or by its place in the list. */
export function ruleAt(
  policy: Boundaries,
  key: string,
): BoundaryRule | undefined {
  const rules = forbidRules(policy);
  return (
    rules.find((rule) => rule.id && rule.id === key) ??
    (/^\d+$/.test(key) ? rules[Number(key)] : undefined)
  );
}

/** Whether a rule is written as `text`, in either language. */
export function ruleIs(rule: BoundaryRule, text: string): boolean {
  const wanted = squeezed(text);
  return [rule.cedar, rule.cel].some(
    (one) => one !== null && squeezed(one) === wanted,
  );
}

/** The template a rule came from: its Cedar, or a CEL text it shipped with before. */
function templateOf(rule: BoundaryRule): RuleTemplate | undefined {
  return RULE_TEMPLATES.find((template) =>
    [template.rule, ...template.formerRules].some((text) => ruleIs(rule, text)),
  );
}

/** Whether a template's rule is already one of the organization's. */
export function hasTemplate(policy: Boundaries, template: RuleTemplate) {
  return forbidRules(policy).some((rule) => templateOf(rule) === template);
}

/** Whether a rule allows everything no forbid rule stops, in Cedar or in CEL. */
export function permitsEverything(rule: BoundaryRule): boolean {
  return (
    rule.effect === "permit" &&
    (ruleIs(rule, PERMIT_EVERYTHING) ||
      (rule.cedar === null && rule.cel?.trim() === "true"))
  );
}

/**
 * How a rule is shown: by its name, a template's name, or its English, never its Cedar. `code` is
 * set only for a rule with no words at all, a CEL rule typed by hand on a server from before
 * Cedar, which is told apart from the next by what it says.
 */
export function ruleLabel(rule: BoundaryRule): RuleLabel & {
  code: string | null;
} {
  const label = wordsOf(rule);
  return { ...label, name: asTitle(label.name) };
}

/**
 * A rule's name as a title: a label, like "Never submit a form", so a sentence it was written as
 * loses its closing full stop. A question or an exclamation keeps its mark, and an ellipsis stays.
 */
function asTitle(name: string): string {
  const trimmed = name.trim();
  return /[^.]\.$/.test(trimmed) ? trimmed.slice(0, -1) : trimmed;
}

/** A sentence's end: ".", "!" or "?", the spaces after it, and a capital to come. */
const SENTENCE_END = /[.!?]\s+(?=[A-Z])/g;

/**
 * `text` cut into sentences at each {@link SENTENCE_END}, each keeping its stop and losing the spaces
 * after it. Found by matching the stop rather than looking behind for it, which Safari reads only
 * from 16.4 (app/tests/older-safari-build.test.ts).
 */
export function sentencesOf(text: string): string[] {
  const sentences: string[] = [];
  let from = 0;
  for (const end of text.matchAll(SENTENCE_END)) {
    sentences.push(text.slice(from, end.index + 1));
    from = end.index + end[0].length;
  }
  sentences.push(text.slice(from));
  return sentences;
}

function wordsOf(rule: BoundaryRule): RuleLabel & { code: string | null } {
  if (rule.name)
    return {
      name: rule.name,
      // Its English under its name, unless the name is that English.
      description:
        rule.description ||
        (rule.english && rule.english !== rule.name ? rule.english : ""),
      code: null,
    };
  const template = templateOf(rule);
  if (template)
    return {
      name: template.name,
      description: template.description,
      code: null,
    };
  // OpenBot's own reading of a rule nobody described: its first sentence, which says what it
  // stops, is the row's name, and the rest is said under it.
  if (rule.english && rule.englishFrom === "reading") {
    const [first, ...rest] = sentencesOf(rule.english.trim());
    return {
      name: first ?? rule.english,
      description: rest.join(" ") || rule.description || "",
      code: null,
    };
  }
  if (rule.english)
    return {
      name: rule.english,
      description:
        rule.description && rule.description !== rule.english
          ? rule.description
          : "",
      code: null,
    };
  if (rule.description)
    return { name: "Custom rule", description: rule.description, code: null };
  return { name: "Custom rule", description: "", code: ruleText(rule) };
}

/**
 * A rule as a save sends it back: its id, its effect, the text that decides it, and its words. Its
 * Cedar where it has some, otherwise its CEL. English that was OpenBot's own reading of the rule is
 * not sent back as though an admin wrote it.
 */
export function ruleInputOf(rule: BoundaryRule): BoundaryRuleInput {
  return {
    ...(rule.id ? { id: rule.id } : {}),
    effect: rule.effect,
    ...(rule.cedar !== null
      ? { cedar: rule.cedar }
      : rule.cel !== null
        ? { cel: rule.cel }
        : {}),
    ...(rule.name ? { name: rule.name } : {}),
    ...(rule.description ? { description: rule.description } : {}),
    ...(rule.english &&
    (rule.englishFrom === "authoring" || rule.englishFrom === null)
      ? { english: rule.english }
      : {}),
  };
}

/** A new rule's text as a save sends it: Cedar, or CEL typed by hand, which OpenBot moves to Cedar. */
export function textInput(text: string): { cedar: string } | { cel: string } {
  return isCedar(text) ? { cedar: text } : { cel: text };
}

/** The whole boundary as a save sends it: the mode, and every rule as it is. */
export function boundariesInput(
  policy: Boundaries,
  rules: BoundaryRuleInput[] = rulesOf(policy).map(ruleInputOf),
): BoundariesInput {
  return { mode: policy.mode, rules };
}

/**
 * The boundary with one rule rewritten in place, keeping its id, its position and its name. A rule
 * shown by a template's name takes that name with it: edited, it no longer reads as the template.
 * `english` is the sentence the new text was written from; without one, the rule keeps none.
 */
export function withRuleReplaced(
  policy: Boundaries,
  rule: BoundaryRule,
  next: string,
  english: string | null,
): BoundariesInput {
  const template = rule.name ? undefined : templateOf(rule);
  return boundariesInput(
    policy,
    rulesOf(policy).map((one) => {
      if (one !== rule) return ruleInputOf(one);
      const {
        cedar: _cedar,
        cel: _cel,
        english: _english,
        ...kept
      } = ruleInputOf(one);
      return {
        ...kept,
        ...(template
          ? { name: template.name, description: template.description }
          : {}),
        ...textInput(next),
        ...(english ? { english } : {}),
      };
    }),
  );
}

/** The boundary without one rule. */
export function withoutRule(
  policy: Boundaries,
  rule: BoundaryRule,
): BoundariesInput {
  return boundariesInput(
    policy,
    rulesOf(policy)
      .filter((one) => one !== rule)
      .map(ruleInputOf),
  );
}

/** The boundary with one rule added at the end of the list. */
export function withRuleAdded(
  policy: Boundaries,
  added: BoundaryRuleInput,
): BoundariesInput {
  return boundariesInput(policy, [...rulesOf(policy).map(ruleInputOf), added]);
}

/**
 * One rule on its own, with everything else allowed, as a replay tests it: what it would have
 * stopped, and nothing a rule already in force stops.
 */
export function ruleOnItsOwn(
  mode: Boundaries["mode"],
  text: string,
): BoundariesDraft {
  return {
    mode,
    rules: [
      { effect: "forbid", ...textInput(text) },
      { effect: "permit", cedar: PERMIT_EVERYTHING },
    ],
  };
}

/** What a rule can be written against in Cedar, in the words an administrator would use. */
export const RULE_ATTRIBUTES: { name: string; meaning: string }[] = [
  {
    name: "action",
    meaning:
      'What the action is for, such as OpenBot::Action::"activate", "type", "navigate", "run_command" or "write_tool".',
  },
  {
    name: "context.tool.name",
    meaning: "The tool, such as computer_click, computer_type or computer_key.",
  },
  {
    name: "principal",
    meaning: 'The Bot taking the action: OpenBot::Bot::"<id>".',
  },
  { name: "context.actor.id", meaning: "The person the Bot is acting for." },
  {
    name: "context.initiator.kind",
    meaning:
      "What started the run: person, routine or handoff. A scheduled run acts as its owner, so context.actor.id alone can't tell you.",
  },
  { name: "context.page.url, .host", meaning: "The page the Bot is on." },
  {
    name: "context.element.name, .role",
    meaning: "The button, link or field being clicked or typed into.",
  },
  { name: "context.key", meaning: "The key pressed, such as enter." },
  {
    name: "context.file.path, .name, .extension",
    meaning: "The file being read or written.",
  },
  { name: "context.command", meaning: "The command being run." },
  {
    name: "context.mcp.server, .tool, .effect",
    meaning:
      "For a connected app's tool: which app, which tool, and read or write.",
  },
];
