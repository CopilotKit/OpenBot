import type { ConversationLevel } from "@/lib/bot-sharing/queries";

/**
 * The words of Bot Admin's sharing, as Atai's design labels them (the prototype's `D.LV`, `D.LVD`
 * and the sharing cards), with "Bot" capitalised as the app's glossary has it.
 */

export const SHARE_CONVERSATIONS = "Share conversations";
export const SHARE_LEARNING = "Share learning";

/** Each card's one line under its title. */
export const CARD_SUMMARY = {
  conversations: "People can see and join each other’s chats with this Bot.",
  learning: "The Bot gets better from use and passes on what it learns.",
} as const;

/** What a gear opens, by its card: the popover's name, for the gear's label and the popover's. */
export const SETTINGS_PER_PERSON = {
  conversations: "Conversations settings per person",
  learning: "Learning settings per person",
} as const;

export const CONVERSATIONS_TITLE = "Conversations";
export const CONVERSATIONS_DESCRIPTION =
  "Who can see and join conversations with this Bot. Private chats are never shared.";

export const EVERYONE_WITH_ACCESS = "Everyone with access";
export const ONLY_SOME = "Only some people and teams";

/** A conversation level's name and its one line, No access to Read & reply. */
export const LEVELS: Record<
  ConversationLevel,
  { label: string; description: string }
> = {
  none: {
    label: "No access",
    description: "Can’t see other people’s conversations with the Bot.",
  },
  read: {
    label: "Read",
    description: "Sees conversations, can’t post in them.",
  },
  read_reply: {
    label: "Read & reply",
    description: "Sees conversations and can join in.",
  },
};

/** The levels a person or team can be set to, in order. */
export const PERSON_LEVELS: readonly ConversationLevel[] = [
  "none",
  "read",
  "read_reply",
];
/** The levels everyone with access can be given: never No access, which is turning it off. */
export const EVERYONE_LEVELS: readonly ConversationLevel[] = [
  "read",
  "read_reply",
];

/** The Share learning popover's two groups. */
export const LEARNING_GROUPS = {
  teaches: {
    title: "Teachers",
    description: "Whose conversations the Bot learns from.",
  },
  benefits: {
    title: "Beneficiaries",
    description: "Who gets the skills and memory this Bot has learned.",
  },
} as const;

export const LEARNING_MODES = {
  everyone: {
    label: EVERYONE_WITH_ACCESS,
    description: "Everyone this Bot is shared with.",
  },
  some: {
    label: ONLY_SOME,
    description: "Pick from the people this Bot is shared with.",
  },
} as const;

/** The person popover's Advanced sections. */
export const PERSON_SECTIONS = {
  conversations: {
    title: "Shared conversations",
    description: "See conversations people have with this Bot, and join in.",
    off: "Off for this whole Bot. Turn on Share conversations to set it per person.",
  },
  learning: {
    title: "Learning",
    description:
      "Benefit from what the Bot has learned, and teach it through their own use.",
    off: "Off for this whole Bot. Turn on Share learning to set it per person.",
  },
} as const;

/** The two Learning checkboxes, replacing the prototype's three-option menu. */
export const LEARNING_CHECKS = {
  teaches: {
    label: "Teaches",
    description: "Their conversations also teach the Bot.",
  },
  benefits: {
    label: "Benefits",
    description: "Gets what the Bot learned from others.",
  },
} as const;

/** In place of the box, for someone who may read a shared conversation but not post in it. */
export const READ_ONLY_LINE =
  "You can read this conversation, but not post in it.";

/** The tag on a read-only member in a conversation's people list. */
export const READ_ONLY_TAG = "Read only";
