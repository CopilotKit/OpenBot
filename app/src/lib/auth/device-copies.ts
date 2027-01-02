import { localStore, sessionStore } from "@openbot/shared/browser-storage";
import { forgetHeldFilesWhere } from "@/components/channels/composer/saved-draft";

/**
 * EVERYTHING THIS DEVICE KEEPS UNDER ONE PERSON, FORGOTTEN WHEN ANOTHER PERSON IS HERE.
 *
 * What the browser keeps of a person is kept under their id, so nobody else's screen reads it:
 * drafts and what was picked for them, a message being sent as the page went, the queue kept for a
 * reload, a try at starting a conversation, comment drafts, a voice call's outbox, and the files held
 * for a draft (IndexedDB), the conversation last open. Every such key is OpenBot's (`openbot`) and
 * names the person after a colon (composer/saved-draft.ts `personalKey`, comments/draft.ts,
 * voice/outbox.ts, sections.tsx).
 *
 * Kept for their return after a sign-out. But once OpenBot answers another person signed in on this
 * page (lib/auth/person-change.ts), the device is theirs now, and the last person's words are not
 * left on it, though no screen of the new one's would show them.
 */
export async function forgetDeviceCopiesOf(person: string): Promise<void> {
  const named = `:${encodeURIComponent(person)}`;
  const mine = (key: string) =>
    key.startsWith("openbot") &&
    (key.includes(`${named}:`) || key.endsWith(named));
  for (const store of [localStore, sessionStore])
    try {
      const kept = store();
      const theirs: string[] = [];
      for (let index = 0; index < kept.length; index++) {
        const key = kept.key(index);
        if (key !== null && mine(key)) theirs.push(key);
      }
      for (const key of theirs) kept.removeItem(key);
    } catch {
      // Storage the browser refuses holds nothing of anybody's.
    }
  await forgetHeldFilesWhere(mine);
}
