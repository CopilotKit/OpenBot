/**
 * The words the Notifications screen gives each kind of update and each way one reaches someone, in
 * one place, for the screen and for the chat cards that read or change where updates go
 * (`get_my_settings`, `update_my_settings`), so a card says what the screen says.
 *
 * FOUND IN THE V4 END-TO-END RUN: a card listed the server's key "appAccessRequest" under "Where
 * updates go", because the cards kept their own copy of these titles, which didn't have it.
 *
 * Its own module, with nothing imported, so the chat cards' bundle doesn't take in the screen.
 */

export const UPDATE_KIND_WORDS = {
  progress: {
    title: "Progress",
    description: "Replies and results from work you weren't watching.",
  },
  decision: {
    title: "Decisions",
    description: "Approvals a Bot needs before it acts.",
  },
  question: {
    title: "Questions",
    description: "Things a Bot asked you and is waiting on.",
  },
  attention: {
    title: "Something needs you",
    description: "What your Bots' proactivity found, every Bot in one message.",
  },
} as const;

/** The section where an admin chooses where they hear about requests for apps. */
export const APP_REQUESTS_TITLE = "Requests for connectors";

/** Every kind of update by its title on the screen, the admin's requests for apps included. */
export const UPDATE_KIND_TITLES: Readonly<Record<string, string>> = {
  progress: UPDATE_KIND_WORDS.progress.title,
  decision: UPDATE_KIND_WORDS.decision.title,
  question: UPDATE_KIND_WORDS.question.title,
  attention: UPDATE_KIND_WORDS.attention.title,
  appAccessRequest: APP_REQUESTS_TITLE,
};

/** The ways an update reaches someone, by the names the screen gives them. */
export const UPDATE_TRANSPORT_TITLES: Readonly<Record<string, string>> = {
  push: "Push",
  email: "Email",
  slack: "Slack",
  teams: "Microsoft Teams",
  telegram: "Telegram",
  sms: "SMS",
};

/**
 * A key the server sent that this app has no words for yet, in words: "fooBar" reads "Foo bar".
 * Never the key itself.
 */
export function keyInWords(key: string): string {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
