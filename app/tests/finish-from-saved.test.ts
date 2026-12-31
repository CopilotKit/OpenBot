import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/*
 * Guard: a Bot's colour is never taken from its seed alone.
 *
 * A Bot carries the finish somebody chose for it. Only when it has none is it drawn in the colour its
 * seed gives. `botFinish(seed, saved)` (app/src/lib/finish.ts, and its phone mirror in
 * mobile/src/orb-palette.ts) is the one place that decides, so:
 *
 * - no file outside the few below turns a seed into a colour itself (orbLook, orbPalette, the
 *   palette's index, the seed's hash, a palette picked by a worked-out index, or a finish named
 *   from one of those);
 * - every call to botFinish or finishAttributes passes the saved finish, `null` where there is no
 *   Bot record (a Bot not yet saved, a sample);
 * - every BotOrb and AbstractAvatar is handed a `finish`, and so is anything else handed a seed;
 * - and those stay required, so a seed-only call does not compile either;
 * - no Bot is coloured from its id or name: no seed falls back to one, none is handed on as a seed,
 *   and no finish or palette is picked by a hash or an index. A Bot with no record here is the
 *   neutral orb (`seed={null}`).
 *
 * FOUND AGAIN: the needs-you board, approvals waiting, the Bot rail, the subthread list, the tasks
 * list and more drew a Bot whose record hadn't loaded from its id (`avatarSeed || botId`), so it
 * showed a colour it doesn't have, then changed.
 *
 * FOUND IN THE REDESIGN: the decision dock drew Allow once in the seed's colour for a Bot somebody
 * had made gold, and so did the main chat, the routines list and every orb that had only a seed.
 * The finish argument was optional, so each of those compiled.
 */

const REPO = join(import.meta.dir, "../..");

/** The files that may turn a seed into a colour, each with why. */
const RESOLVERS: Record<string, string> = {
  "app/src/lib/finish.ts":
    "the one place a Bot's colour is decided: its saved finish, else its seed's",
  "app/src/lib/orb-look.ts":
    "the seed's look (palette and tilt), read by finish.ts and by the orb drawing below",
  "app/src/lib/orb-palette.ts": "the seed-to-palette table itself",
  "mobile/src/orb-palette.ts":
    "the phone's mirror of the palette table and of botFinish",
  "app/src/components/agents/bot-orb.tsx":
    "the orb drawing: with the redesign off it paints its seed's look, as before finishes; on, it calls botFinish with the finish it is handed",
  "mobile/src/components/bot-orb.tsx":
    "the phone's orb drawing, the same two ways as the web app's",
};

/** A call that turns a seed into a colour, or a palette or finish picked by a worked-out index. */
const SEED_TO_COLOUR =
  /\b(?:orbLook|orbPalette|orbIndex|paletteIndex|seedHash)\s*\(|\b(?:ORB_PALETTES|FINISHES|FINISH_NAMES)\s*(?:\[\s*(?!\d+\s*\])|\.at\s*\()/g;

/**
 * A seed that falls back to something. A Bot's record always carries its seed, so what a seed falls
 * back to is the Bot's id or name, which seeds a colour the Bot doesn't have (and changes once the
 * record arrives). With no record, a Bot is the neutral orb: the seed is null.
 */
const SEED_FALLBACK =
  /\b\w*[sS]eed(?:Of\s*\??\.?\s*\([^()]*\))?\s*(?:\?\?|\|\|)\s*(?!null\b|undefined\b|["'`])([\w$.?]+)/g;

/**
 * What a seed may be handed: a seed (`bot.avatarSeed`, `seedOf(id)`, `lead.seed`), null for a Bot with
 * no record, a fixed sample's literal, or the type it is declared with. Anything else is an id, a
 * key or a name by another name (`place.lead`, `asker`, `only`), which seeds a colour the Bot doesn't
 * have.
 */
const SEED_LIKE =
  /[sS]eed|^(?:null|undefined|""|''|``|\d+)$|^(?:string|null|undefined)(?:\s*\|\s*(?:string|null|undefined))*$/;

/** Where a Bot's seed is handed on: a seed prop or key, and a boring-avatars face's name. */
const SEED_PLACE = /\b(?:seed|avatarSeed)\s*(=\s*\{|:\s*)/g;

/**
 * A finish named from what a seed gives. `finishNamed(picked)` names one somebody chose, which is
 * the point; fed a seed, it is a seed turned into a colour by another road.
 */
const FROM_A_SEED = /seed|orbLook|orbPalette/i;

/** The source with its comments taken out, and every string and template emptied. */
function code(source: string): string {
  let out = "";
  let i = 0;
  while (i < source.length) {
    const c = source[i];
    const next = source[i + 1];
    if (c === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") i++;
    } else if (c === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2);
      i = end === -1 ? source.length : end + 2;
    } else if (c === '"' || c === "'" || c === "`") {
      out += c;
      i++;
      while (i < source.length && source[i] !== c) {
        if (source[i] === "\\") i++;
        // A newline ends a broken ' or " string, so one stray quote can't swallow the file.
        else if (source[i] === "\n" && c !== "`") break;
        i++;
      }
      out += c;
      i++;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** The text from `open` to its matching `close`, at depth zero of (), [] and {}. */
function balanced(text: string, from: number, close: string): string | null {
  let depth = 0;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (depth === 0 && c === close) return text.slice(from, i);
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      if (depth === 0) return null;
      depth--;
    }
  }
  return null;
}

/** How many arguments a call's argument text holds. */
function argumentCount(args: string): number {
  let depth = 0;
  let count = args.trim() ? 1 : 0;
  for (let i = 0; i < args.length; i++) {
    const c = args[i];
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    else if (c === "," && depth === 0 && args.slice(i + 1).trim()) count++;
  }
  return count;
}

/** Every way a source takes a Bot's colour from its seed alone, as lines to show. */
function seedOnly(source: string, file = ""): string[] {
  const text = code(source);
  const found: string[] = [];
  if (!(file in RESOLVERS)) {
    for (const match of text.matchAll(SEED_TO_COLOUR))
      found.push(`turns a seed into a colour: ${match[0].trim()}`);
    for (const match of text.matchAll(/\bfinishNamed\s*\(/g)) {
      const args = balanced(text, match.index + match[0].length, ")");
      if (args !== null && FROM_A_SEED.test(args))
        found.push(`names a finish from a seed: finishNamed(${args.trim()})`);
    }
  }
  for (const match of text.matchAll(/\b(botFinish|finishAttributes)\s*\(/g)) {
    const before = text.slice(Math.max(0, match.index - 9), match.index);
    if (/function\s*$/.test(before)) continue;
    const args = balanced(text, match.index + match[0].length, ")");
    if (args !== null && argumentCount(args) < 2)
      found.push(`${match[1]}(${args.trim()}) without the saved finish`);
  }
  // A wrapper that hands the resolver a saved finish it may be called without opens the hole again.
  if (/\b(?:botFinish|finishAttributes)\s*\(/.test(text))
    for (const match of text.matchAll(/\b(saved\w*)\s*\?\s*:/g))
      found.push(`takes the saved finish as optional: ${match[1]}?`);
  // Any element handed a Bot's seed is handed its finish too: an orb, or a row that draws one.
  for (const match of text.matchAll(/<([A-Z]\w*)(?=[\s/>])/g)) {
    const props = balanced(text, match.index + match[0].length, ">") ?? "";
    if (/\{\s*\.\.\./.test(props)) continue;
    const orb = match[1] === "BotOrb" || match[1] === "AbstractAvatar";
    if (
      (orb || /(?:^|\s)seed\s*=/.test(props)) &&
      !/(?:^|\s)(?:finish|saved)\s*=/.test(props)
    )
      found.push(`<${match[1]}> without a finish`);
    if (/(?:^|\s)seedOf\s*=/.test(props) && !/(?:^|\s)finishOf\s*=/.test(props))
      found.push(`<${match[1]}> given seedOf without finishOf`);
  }
  for (const each of fromAnIdOrName(source, text)) found.push(each);
  return found;
}

/** Every Bot coloured from its id or name: a seed falling back to one, or one handed on as a seed. */
function fromAnIdOrName(source: string, text: string): string[] {
  const found: string[] = [];
  // Another record's seed for the same Bot (the list's, under the answer's) is still its seed.
  for (const match of text.matchAll(SEED_FALLBACK))
    if (!/[sS]eed$/.test(match[1]))
      found.push(`a seed that falls back to ${match[1]}`);
  const handed = (value: string | null, where: string) => {
    const shown = (value ?? "").trim();
    // A type (`seed: Message | null`) declares something else that happens to be called seed.
    if (shown && !SEED_LIKE.test(shown) && !/^[A-Z]/.test(shown))
      found.push(`${where} is ${shown}`);
  };
  for (const match of text.matchAll(SEED_PLACE)) {
    const at = match.index + match[0].length;
    const value = match[1].startsWith("=")
      ? balanced(text, at, "}")
      : // A key's value (or a parameter's type) runs to the next comma, bracket or line.
        (/^[^,;})\n]*/.exec(text.slice(at))?.[0] ?? null);
    handed(value, "a seed");
  }
  for (const match of text.matchAll(/\b(botFinish|finishAttributes)\s*\(/g)) {
    const args = balanced(text, match.index + match[0].length, ")") ?? "";
    const first = /^[^,]*/.exec(args)?.[0] ?? "";
    if (!/^\s*\w+\s*:/.test(first)) handed(first, `${match[1]}'s seed`);
  }
  // A boring-avatars face draws from its name: a Bot's is its seed, never its id.
  if (/from\s+["']boring-avatars["']/.test(source))
    for (const match of text.matchAll(/<Avatar(?=[\s/>])/g)) {
      const props = balanced(text, match.index + match[0].length, ">") ?? "";
      const name = /(?:^|\s)name\s*=\s*\{([^{}]*)\}/.exec(props)?.[1] ?? "";
      handed(name, "a face's name");
    }
  return found;
}

/** Every .ts and .tsx under a directory, relative to the repository, less what `skip` names. */
function sources(dir: string, skip: string[]): string[] {
  return readdirSync(join(REPO, dir)).flatMap((name) => {
    const path = join(dir, name);
    if (skip.some((each) => path === each || path.startsWith(`${each}/`)))
      return [];
    if (statSync(join(REPO, path)).isDirectory()) return sources(path, skip);
    return /\.tsx?$/.test(name) && !/\.(test|d)\.tsx?$/.test(name)
      ? [path]
      : [];
  });
}

const FILES = [
  ...sources("app/src", ["app/src/lib/api/generated"]),
  ...sources("mobile/src", ["mobile/src/api/generated"]),
  ...sources("mobile/app", []),
];

describe("the rule", () => {
  test("finds a Bot coloured from its seed alone", () => {
    for (const each of [
      "const look = orbLook(bot.avatarSeed);",
      "const colors = orbPalette(seed);",
      "const finish = finishNamed(orbLook(seed).name);",
      "const finish = finishNamed(bot.avatarSeed);",
      // A wrapper that makes the saved finish optional again.
      "function rowFinish(seed: string, saved?: string | null) {\n  return finishAttributes(seed, saved);\n}",
      "const p = ORB_PALETTES[index];",
      "const drawn = botFinish(seed);",
      "const drawn = botFinish(bot.avatarSeed ?? bot.id);",
      // The decision dock, before it read the saved finish.
      "return finishAttributes(options.seedOf?.(asker) ?? asker);",
      "const a = <BotOrb name={bot.name} seed={bot.avatarSeed} size={20} />;",
      "const a = <AbstractAvatar\n  name={bot.name}\n  seed={bot.avatarSeed}\n/>;",
      // Coloured from its id or name: a seed that falls back to one, or one handed on as a seed.
      "const a = <BotOrb finish={bot?.finish} name={n} seed={bot?.avatarSeed || botId} />;",
      // The decision dock, after it read the saved finish but before it stopped using the asker's id.
      "return finishAttributes(\n  options.seedOf?.(asker) ?? asker,\n  options.savedFinishOf(asker),\n);",
      "const seed = bots.find((one) => one.id === id)?.avatarSeed ?? id;",
      "const a = <Orb finish={finish} name={name} seed={seed ?? name} />;",
      "const a = <Row seed={seedOf?.(bot.id) || bot.id} finish={f} />;",
      "const a = <BotOrb finish={f} name={n} seed={bot.id} />;",
      "const look = { seed: row.botId, finish: null };",
      // An id by any other name: the main chat's lead, before it had a record.
      "const lead = bots.get(id) ?? { id, name, seed: place.lead, finish: null };",
      "return finishAttributes(scope.botId, saved);",
      'import Avatar from "boring-avatars";\nconst a = <Avatar name={id} size={20} />;',
      // A finish or palette picked by a hash or an index of an id.
      "const finish = FINISHES[hash(bot.id) % FINISHES.length];",
      "const finish = FINISH_NAMES.at(index);",
      // A seed handed on with its finish left behind.
      "const a = <BotRow name={n} seed={bot.avatarSeed} />;",
      "const a = <ItemCard item={item} seedOf={seedOf} />;",
    ])
      expect({ each, found: seedOnly(each).length > 0 }).toEqual({
        each,
        found: true,
      });
  });

  test("passes a Bot drawn with its saved finish", () => {
    for (const each of [
      "const drawn = botFinish(seed, bot.finish);",
      "const drawn = botFinish(seed, null);",
      "return seed ? finishAttributes(seed, options.savedFinishOf(asker)) : {};",
      "const seed = answered?.avatarSeed ?? listed?.avatarSeed;",
      "const a = <BotOrb finish={bot.finish} name={bot.name} seed={seed} />;",
      "const a = <BotOrb\n  seed={lead.seed}\n  finish={null}\n  name={n}\n  state={on ? 'working' : 'idle'}\n/>;",
      "const a = <AbstractAvatar {...bot} size={20} />;",
      "const p = ORB_PALETTES[0].mesh;",
      "const drawn = finishNamed(picked ?? value);",
      "export function botFinish(seed: string, saved: string | null | undefined) {}",
      "const a = <BotOrbs bots={bots} />;",
      // No record of the Bot: the neutral orb, never a colour from its id.
      "const a = <BotOrb finish={bot?.finish} name={n} seed={bot?.avatarSeed ?? null} />;",
      "const seed = bots.find((one) => one.id === id)?.avatarSeed || undefined;",
      "const look = { seed: bot.avatarSeed, finish: bot.finish ?? null };",
      "const a = <ItemCard item={item} seedOf={seedOf} finishOf={finishOf} />;",
      'import Avatar from "boring-avatars";\nconst a = <Avatar name={seed} size={20} />;',
      "export function rowFinish(seed: string | null, saved: string | null) {}",
    ])
      expect({ each, found: seedOnly(each) }).toEqual({ each, found: [] });
  });

  test("a call in a comment or a string is not counted", () => {
    expect(
      seedOnly(
        '// botFinish(seed)\nconst a = "orbLook(seed)";\n/* <BotOrb seed={s} /> */',
      ),
    ).toEqual([]);
  });

  test("a resolver may turn a seed into a colour; a screen may not", () => {
    const source = "const look = orbLook(seed);";
    expect(seedOnly(source, "app/src/lib/finish.ts")).toEqual([]);
    expect(
      seedOnly(source, "app/src/components/routines/bot-group.tsx"),
    ).toHaveLength(1);
  });
});

describe("every Bot is drawn with its saved finish", () => {
  test("no file takes a Bot's colour from its seed alone", () => {
    const found = FILES.flatMap((file) =>
      seedOnly(readFileSync(join(REPO, file), "utf8"), file).map(
        (each) => `${file}: ${each}`,
      ),
    );
    expect(found).toEqual([]);
  });

  test("the saved finish stays a required argument and prop", () => {
    const optional = [
      ["app/src/lib/finish.ts", /\bsaved\s*\?\s*:/],
      ["mobile/src/orb-palette.ts", /\bsaved\s*\?\s*:/],
      ["app/src/components/agents/bot-orb.tsx", /\bfinish\s*\?\s*:/],
      ["app/src/components/agents/abstract-avatar.tsx", /\bfinish\s*\?\s*:/],
      ["mobile/src/components/bot-orb.tsx", /\bfinish\s*\?\s*:/],
    ] as const;
    const loose = optional
      .filter(([file, rule]) =>
        rule.test(code(readFileSync(join(REPO, file), "utf8"))),
      )
      .map(([file]) => file);
    expect(loose).toEqual([]);
  });

  test("every listed resolver still exists and still turns a seed into a colour", () => {
    const once = new RegExp(SEED_TO_COLOUR.source);
    const stale = Object.keys(RESOLVERS).filter(
      (file) =>
        !FILES.includes(file) ||
        !once.test(code(readFileSync(join(REPO, file), "utf8"))),
    );
    expect(stale).toEqual([]);
  });

  test("it reads the screens it means to", () => {
    // A path that moved would leave the guard reading nothing.
    expect(FILES).toContain(
      "app/src/components/channels/requests/request-dock.tsx",
    );
    expect(FILES).toContain("app/src/components/routines/bot-group.tsx");
    expect(FILES).toContain("mobile/app/conversation.tsx");
    expect(FILES).toContain("mobile/src/check-ins.tsx");
  });
});
