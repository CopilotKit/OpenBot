import * as SecureStore from "expo-secure-store";

/**
 * The Bot a person last sent to from Home, kept on this phone for them, so Home opens on it again. Only an id: whether
 * it is still one they can use is Home's rule (home.ts `homeRecipient`), read against their Bots each time.
 */
function keyFor(personId: string): string {
  // The store's keys take letters, digits, ".", "-" and "_" only.
  return `openbot.home.bot.${personId.replace(/[^A-Za-z0-9._-]/g, "_")}`;
}

export async function readHomeRecipient(
  personId: string,
): Promise<string | null> {
  return SecureStore.getItemAsync(keyFor(personId)).catch(() => null);
}

export async function keepHomeRecipient(
  personId: string,
  botId: string,
): Promise<void> {
  await SecureStore.setItemAsync(keyFor(personId), botId).catch(
    () => undefined,
  );
}
