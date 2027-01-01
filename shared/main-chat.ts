/**
 * A BOT'S MAIN CHAT IS NEVER DELETED OR MOVED FROM A MENU. It is the person's one standing
 * conversation with the Bot, where its work reports back and its subthreads start: no app offers
 * Delete or Move to… on it, in any menu. Its subthreads offer both.
 *
 * The one rule every app asks (the web app's menus, OpenBot Mobile's), so no menu decides it alone.
 * The server refuses both on a main chat as well.
 */
export function offersDeleteAndMove(conversation: {
  /** The Bot's main chat (`main` on a conversation); absent is not. */
  main?: boolean | null;
}): boolean {
  return conversation.main !== true;
}
