import enSettings from "./locales/en/settings.json";
import zhSettings from "./locales/zh/settings.json";

/**
 * EVERY LANGUAGE OPENBOT HAS WORDS IN, AND THE FILES THOSE WORDS ARE IN.
 *
 * One directory per language under `locales/`, and in it one file per NAMESPACE, a namespace being
 * what one feature owns: the screen it draws, or one area of one. Nothing else lives there, so two
 * people writing words never open the same file. A feature pull request writes its English in its
 * own namespace; a translation pull request edits only its own language's directory. Neither one
 * can conflict with the other in a merge, which is the whole point of the layout: with a single
 * catalog per language, or a single file per screen shared by every language, every open
 * translation pull request conflicts with `main` after each merge, and the second one to merge
 * throws the first one's work away.
 *
 * A key inside a namespace is flat and dotted, `appearance.theme.label`, the way
 * `chrome.i18n`'s `messages.json` and React Native's own catalogs are. A key is then found by
 * searching the file for it, a duplicate is two identical lines in one file, and
 * `app/tests/i18n-catalogs.test.ts` fails on one. What a screen asks for is the namespace and the
 * key together, `settings.appearance.theme.label`, spelled out in `TranslationKey` below from the
 * English files: a key the English catalog does not have is a type error here, and a language that
 * is missing one falls back to English rather than leaving a blank where words were.
 *
 * The shape is `i18next`'s and Lingui's resource shape on purpose — a language directory, a
 * namespace file, a key per line — so a library can take these files over without a migration, and
 * what is here stays a thin reader of them. The reader is this app's own because the two things it
 * must do are checks the libraries make optional: refusing a key the English catalog does not have
 * (a compile error, not a string that shows up on a screen), and reporting words a language is
 * missing instead of throwing where a person is reading.
 */

export const CATALOGS = {
  en: { settings: enSettings },
  zh: { settings: zhSettings },
} as const;

/** A language OpenBot has words in: a directory under `locales/`. */
export type Language = keyof typeof CATALOGS;

/**
 * The languages, English first: the order a picker lists them in, and the order they are written
 * in. `app/tests/i18n-catalogs.test.ts` holds this list to the directories on disk, so a language
 * added as a directory alone is a failing test rather than a language nothing ever draws.
 */
export const LANGUAGES = [
  "en",
  "zh",
] as const satisfies ReadonlyArray<Language>;

/** What one language's catalogs hold, namespace by namespace. */
type Catalog<L extends Language> = (typeof CATALOGS)[L];

/** A namespace: the name of a file under every language's directory. */
export type Namespace = keyof Catalog<"en"> & string;

/**
 * Every key a screen can ask for: the namespace, a dot, and the key inside that namespace's English
 * file. English holds the shape every other language must have — it is the language the rest are
 * translated from — so a key is one the English catalog has, and the type says so.
 */
export type TranslationKey = {
  [N in Namespace]: `${N}.${keyof Catalog<"en">[N] & string}`;
}[Namespace];
