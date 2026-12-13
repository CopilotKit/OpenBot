# OpenBot's words, in every language

One directory per language, one file per namespace:

```
app/src/i18n/locales/
  en/settings.json     Appearance, Theme, and the rest of Settings
  zh/settings.json     the same keys, in Chinese
```

A **namespace** is what one feature owns — a screen, or one area of one. A **key** is flat and
dotted, `appearance.theme.label`, and a screen asks for `settings.appearance.theme.label`: the
namespace, then the key.

```tsx
const { t } = useTranslation();

<ItemTitle>{t("settings.appearance.theme.label")}</ItemTitle>
```

## Why this never conflicts

Two pull requests touch the same file only when they write the same namespace in the same language.

- **A feature** writes its English in its own namespace, `locales/en/<namespace>.json`.
- **A translation** edits only its own language's directory, `locales/<language>/`.
- **Two translators of different languages** never share a file.

There is no single shared catalog and no file per screen spanning every language, so a translation
pull request that sits open while three features merge still merges clean.

## Adding a screen's words

1. Pick the namespace. A screen that has one area of its own is `settings`; a screen of its own
   names itself, `channels`.
2. Write the English in `locales/en/<namespace>.json`, one key per line, sorted, `{name}` where a
   value goes.
3. Ask for the key at the screen: `t("<namespace>.<key>")`. A key the English file does not have is a
   type error, not a blank on the screen.
4. Name the namespace in `CATALOGS` in `catalogs.ts` if it is new.

The feature pull request writes no translation: it leaves the other languages' files to their
translators, and until they translate it, they see the English.

## Adding a language

1. `app/src/i18n/locales/<language>/` — one file per namespace, the same keys as English.
2. Name it in `CATALOGS` in `catalogs.ts`, and in `LANGUAGES` (English first).
3. Who translated it goes beside it: a `CREDITS.md` in the language's directory, one translator per
   line. A translator's pull request touches that directory alone.
4. Turn it on for people once every screen it draws has words in it. `navigator.language` does not
   choose on its own, on purpose: a screen in two languages is worse than a screen in one.

`app/tests/i18n-catalogs.test.ts` fails a language whose keys, placeholders or namespaces differ
from English, a duplicate key, and a language directory `LANGUAGES` does not list.

## What a missing translation does

Shows the English. Never throws, never draws a blank. A key no catalog has is named once in the
console by `translate`, and `missingTranslations()` lists what was named, which is what a report of
"what is left to translate" reads.
