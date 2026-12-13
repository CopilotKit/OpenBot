import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { CATALOGS, LANGUAGES } from "@/i18n/catalogs";
import {
  forgetMissingTranslations,
  interpolate,
  missingTranslations,
  resolve,
  translate,
} from "@/i18n/translate";

/**
 * A LANGUAGE THAT IS MISSING WORDS IS A FAILING TEST, NOT A BLANK ON A SCREEN.
 *
 * The catalogs under `src/i18n/locales/` are one directory per language and one file per namespace
 * (`src/i18n/README.md`), so a translation pull request touches its own files and never conflicts
 * with a feature's. That only holds while every language has exactly the keys English has: a
 * language with a key English does not have is a key nothing will ever draw, and a language
 * missing one draws English there today and nothing at all once English is translated away.
 *
 * So this reads the files themselves, not the imports: a duplicate key (which JSON keeps the last
 * of, silently), an extra or missing key, a placeholder a translator mistyped, a language directory
 * the app does not list, and a namespace one language has and another does not are all failures
 * here, once, before any of them reaches a screen.
 */

const LOCALES = join(import.meta.dir, "..", "src", "i18n", "locales");

const directories = readdirSync(LOCALES, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();

function fileOf(language: string, namespace: string): string {
  return readFileSync(join(LOCALES, language, `${namespace}.json`), "utf8");
}

/**
 * Every key in a JSON object's text, as written, in order, including the same key twice. `JSON.parse`
 * keeps the last of a duplicate and says nothing, so a duplicate has to be read off the text itself.
 * An object's key is always a string and then a colon; a value that ends the object or the pair
 * before it comes after a comma or a brace, never a colon, so nothing else matches.
 */
function keysWritten(catalog: string): string[] {
  return [...catalog.matchAll(/"((?:[^"\\]|\\.)*)"\s*:/g)].map(
    (match) => match[1],
  );
}

/** `{name}`, `{count}`: the placeholders in one line of words. */
function placeholders(words: string): string[] {
  return [...words.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
}

const namespaces = Object.keys(CATALOGS.en);

describe("the catalogs on disk", () => {
  test("every language that has a directory is a language the app lists, English first", () => {
    expect(directories).toEqual([...LANGUAGES].sort());
    expect(LANGUAGES[0]).toBe("en");
    expect(Object.keys(CATALOGS)).toEqual([...LANGUAGES]);
  });

  test("every language has a file for every namespace English has, and no other file", () => {
    for (const language of directories) {
      const files = readdirSync(join(LOCALES, language)).sort();
      expect({ language, files }).toEqual({
        language,
        files: namespaces.map((namespace) => `${namespace}.json`).sort(),
      });
    }
  });

  for (const namespace of namespaces) {
    describe(namespace, () => {
      const english = CATALOGS.en[
        namespace as keyof typeof CATALOGS.en
      ] as Record<string, string>;

      for (const language of directories) {
        const catalog = fileOf(language, namespace);

        test(`${language}: the words are exactly English's keys`, () => {
          const words = JSON.parse(catalog) as Record<string, string>;
          expect(Object.keys(words).sort()).toEqual(
            Object.keys(english).sort(),
          );
        });

        test(`${language}: no key is written twice`, () => {
          const written = keysWritten(catalog);
          const parsed = JSON.parse(catalog) as Record<string, string>;
          const seen = new Set<string>();
          const twice = written.filter((key) => {
            if (seen.has(key)) return true;
            seen.add(key);
            return false;
          });
          expect(twice).toEqual([]);
          // A flat file writes each key once, so the text's keys are the object's.
          expect(written.length).toBe(Object.keys(parsed).length);
        });

        test(`${language}: every key has words, and its {placeholders} are English's`, () => {
          const words = JSON.parse(catalog) as Record<string, string>;
          for (const key of Object.keys(english)) {
            expect({ language, key, words: words[key]?.trim() !== "" }).toEqual(
              {
                language,
                key,
                words: true,
              },
            );
            expect({
              language,
              key,
              at: placeholders(words[key] ?? ""),
            }).toEqual({
              language,
              key,
              at: placeholders(english[key]),
            });
          }
        });
      }
    });
  }
});

describe("a key written twice is read off the text", () => {
  test("the reader finds both of a duplicate that JSON.parse would keep the last of", () => {
    const duplicated =
      '{"appearance.theme.label": "Theme", "appearance.theme.label": "Skin"}';
    expect(keysWritten(duplicated)).toEqual([
      "appearance.theme.label",
      "appearance.theme.label",
    ]);
    expect(Object.keys(JSON.parse(duplicated))).toEqual([
      "appearance.theme.label",
    ]);
  });
});

describe("the words for a key", () => {
  const english = { "appearance.theme.label": "Theme" };

  test("are in the language asked for", () => {
    expect(
      resolve(
        {
          en: { settings: english },
          zh: { settings: { "appearance.theme.label": "主题" } },
        },
        "zh",
        "settings.appearance.theme.label",
      ),
    ).toBe("主题");
  });

  test("are English when that language has not translated the key", () => {
    expect(
      resolve(
        { en: { settings: english }, zh: { settings: {} } },
        "zh",
        "settings.appearance.theme.label",
      ),
    ).toBe("Theme");
  });

  test("are nothing at all when no catalog has the key", () => {
    expect(
      resolve(
        { en: { settings: {} } },
        "en",
        "settings.appearance.theme.label",
      ),
    ).toBeUndefined();
  });

  test("reach a screen in the catalog's own language", () => {
    expect(translate("settings.appearance.theme.label", undefined, "zh")).toBe(
      "主题",
    );
    expect(translate("settings.appearance.theme.label")).toBe("Theme");
  });

  test("are the English ones, said once in the console, when no catalog has the key", () => {
    forgetMissingTranslations();
    const bare = { en: { settings: {} } };
    expect(
      translate("settings.appearance.theme.description", undefined, "zh", bare),
    ).toBe("settings.appearance.theme.description");
    expect(
      translate("settings.appearance.theme.description", undefined, "zh", bare),
    ).toBe("settings.appearance.theme.description");
    expect(missingTranslations()).toEqual([
      "settings.appearance.theme.description",
    ]);
  });
});

describe("{values} in the words", () => {
  test("fill from what the screen passes", () => {
    expect(interpolate("Hello, {name}.", { name: "Ada" })).toBe("Hello, Ada.");
    expect(interpolate("{count} bots", { count: 3 })).toBe("3 bots");
  });

  test("come through a catalog's words, and a value the screen did not pass stays as written", () => {
    const catalog = {
      en: { settings: { "appearance.theme.label": "Theme: {name}" } },
    };
    expect(
      translate(
        "settings.appearance.theme.label",
        { name: "Skin" },
        "en",
        catalog,
      ),
    ).toBe("Theme: Skin");
    expect(
      translate("settings.appearance.theme.label", {}, "en", catalog),
    ).toBe("Theme: {name}");
  });

  test("are left standing when a screen passes no values at all", () => {
    expect(interpolate("Hello, {name}.")).toBe("Hello, {name}.");
  });
});
