/**
 * Written by scripts/generate-mobile-shared.ts from shared/outside-steps.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * The steps OpenBot gives that happen in another product's own screens, each with the vendor's own
 * docs that say it, so a step can be checked against them again in one place.
 *
 * FOUND IN USE (12 Dec 2026): connecting a ChatGPT plan told a person "Under Security and login,
 * switch on “Enable device code sign-in”". His ChatGPT had no such section, and he was on a company
 * workspace, where only the workspace's admin can turn it on. OpenAI's own Codex docs name neither a
 * section nor a switch: "Enable device code login in your ChatGPT security settings (personal
 * account) or ChatGPT workspace permissions (workspace admin)". OpenAI's help articles disagree on
 * the section's name ("Security" in one, "Security and login" in another), and third-party guides
 * quote three different switch labels. So a step names only what the vendor's own docs name, and
 * links the place where the vendor links it.
 *
 * Every step here is read from the web app and the phone (scripts/generate-mobile-shared.ts copies
 * this file), and `shared/outside-steps.test.ts` holds each to a doc on the vendor's own site.
 */

/** A vendor's own page that says a step, and what it says, quoted. */
export type OutsideStepDoc = { url: string; quote: string };

export type OutsideStep = {
  /** The product whose screens the step happens in. */
  product: string;
  /** The sentence OpenBot shows, word for word. */
  says: string;
  /** Where OpenBot's link for it opens, where it links one. */
  opens?: string;
  /** The vendor's own current docs that back the sentence and the link. */
  docs: readonly OutsideStepDoc[];
  /** The day the docs were last read against the sentence. */
  read: string;
};

/** OpenAI's Codex docs on signing in, which ChatGPT's plan sign-in is. */
const CODEX_AUTH_DOC = "https://learn.chatgpt.com/docs/auth";

export const OUTSIDE_STEPS = {
  /** A personal ChatGPT account turns on device code sign-in itself. */
  chatgptDeviceCodeYours: {
    product: "ChatGPT",
    says: "Turn on device code sign-in in your ChatGPT security settings.",
    opens: "https://chatgpt.com/#settings/Security",
    docs: [
      {
        url: CODEX_AUTH_DOC,
        quote:
          "Enable device code login in your ChatGPT security settings (personal account)",
      },
      {
        // OpenAI's help center links ChatGPT's security settings at this address.
        url: "https://help.openai.com/en/articles/7967234",
        quote: "chatgpt.com/#settings/Security",
      },
    ],
    read: "2026-12-12",
  },
  /**
   * A company or school ChatGPT workspace: only its admin can turn it on, in the workspace's
   * permissions, and the person's own security settings don't override it.
   */
  chatgptDeviceCodeWorkspace: {
    product: "ChatGPT",
    says: "On a work or school ChatGPT account, ask your ChatGPT workspace admin to turn on device code sign-in for Codex in the workspace's permissions.",
    docs: [
      {
        url: CODEX_AUTH_DOC,
        quote: "or ChatGPT workspace permissions (workspace admin)",
      },
    ],
    read: "2026-12-12",
  },
  /**
   * OpenAI's page for the code. ChatGPT's plan sign-in is Codex's, so the page asks for "the
   * 9-character code displayed in your terminal" and is titled for granting access to Codex CLI.
   * FOUND IN USE (12 Dec 2026): a person reached it and didn't know what to type. OpenAI's Codex docs
   * give the step ("sign in, then enter the one-time code"); the page's own words, read off a
   * person's screen that day, are behind a sign-in, so no doc quotes them.
   */
  chatgptDeviceCodePage: {
    product: "ChatGPT",
    says: "Enter this code on the OpenAI page that opened. That page says “terminal” and “Codex CLI”: that's expected.",
    docs: [
      {
        url: CODEX_AUTH_DOC,
        quote:
          "Open the link in your browser, sign in, then enter the one-time code.",
      },
    ],
    read: "2026-12-12",
  },
} as const satisfies Record<string, OutsideStep>;

/** What to do instead when device code sign-in can't be turned on: a key needs no ChatGPT setting. */
export const USE_AN_API_KEY_INSTEAD = "Or use an API key instead.";

/**
 * What OpenBot says when ChatGPT won't sign in with a code: device code sign-in is off. Both cases,
 * a personal account and a workspace, and the way in that needs neither.
 */
export const CHATGPT_DEVICE_CODE_OFF = [
  "Device code sign-in is probably off for your ChatGPT account.",
  OUTSIDE_STEPS.chatgptDeviceCodeYours.says,
  OUTSIDE_STEPS.chatgptDeviceCodeWorkspace.says,
  USE_AN_API_KEY_INSTEAD,
].join(" ");
