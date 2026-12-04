import type { QueryClient } from "@tanstack/react-query";
import { appSetupQueryOptions, appsQueryOptions } from "@/lib/apps/queries";
import { desktopShell } from "@/lib/desktop/shell";
import { embedConfig } from "@/lib/embed/config";
import { signsInInThisWindow } from "./consent-tab";
import { fromDirectory } from "./provider-vocabulary";
import { pluginKeys } from "./queries";

/**
 * The consents waiting for the window to be back in front, by app key: how each is confirmed, and,
 * embedded, until when it is asked again.
 */
const pending = new Map<
  string,
  { confirm: () => Promise<unknown>; until: number }
>();

/**
 * How long an embedded consent is asked about again at each return, while the vendor's answer is
 * still "not connected": as long as a person takes over a sign-in, and no longer.
 */
const EMBEDDED_WAIT_MS = 15 * 60_000;

/** The client the last consent was started through, which refreshes the lists afterwards. */
let client: QueryClient | null = null;

/**
 * Confirm an app's consent once OpenBot Desktop's window is back in front, whatever screen it is on.
 * The same for OpenBot embedded in another app's page, where the consent ran in a tab of its own
 * (lib/plugins/consent-tab.ts) that comes back to a page that closes it: the host page has the
 * focus again once the person is done there.
 *
 * The window sends the consent to the person's default browser, and that browser comes back to
 * `/desktop-return`, which is not signed in and asks the API nothing. So the window, which is signed
 * in, confirms the account itself when the person comes back to it, and then reads every plugin list
 * again so Connections, Browse apps and the app's own page all say Connected. Not tied to the screen
 * that started it, because the person may have moved on, and the account's own page leaves it here
 * rather than asking a second time.
 *
 * Once per consent: a second consent for the same app before the window was back waits on the same
 * step. Where each action is authorized on its own, the consent ends at the verifier instead
 * (`finishOnReturn` and `finishInBackground`), so nothing is confirmed here. In a browser the consent
 * comes back to the page that confirms it, so nothing waits.
 */
export function confirmOnReturn(
  queryClient: QueryClient,
  serverId: string,
  confirm: () => Promise<unknown>,
): void {
  /*
   * A Home Screen web app's sign-in goes in its own window and comes back to the page that confirms
   * it (`signsInInThisWindow`). Should iOS show the sign-in over the web app instead, the web app has
   * the focus again once the person is done, and confirms it then, as here.
   */
  if (!desktopShell() && embedConfig() === undefined && !signsInInThisWindow())
    return;
  pending.set(serverId, { confirm, until: Date.now() + EMBEDDED_WAIT_MS });
  client = queryClient;
  listen();
}

/** One listener for every consent waiting, on whichever window this is. */
function listen(): void {
  window.removeEventListener("focus", confirmPending);
  window.addEventListener("focus", confirmPending, { once: true });
}

/** Whether a confirm's answer says the account is there. */
function connected(answer: PromiseSettledResult<unknown>): boolean {
  return (
    answer.status === "fulfilled" &&
    (answer.value as { connected?: unknown } | null)?.connected === true
  );
}

async function confirmPending(): Promise<void> {
  const queryClient = client;
  const waiting = [...pending.entries()];
  pending.clear();
  client = null;
  if (!queryClient || waiting.length === 0) return;
  const setup = await queryClient
    .fetchQuery(appSetupQueryOptions())
    .catch(() => null);
  if (setup?.authorizesPerAction) return;
  /*
   * ONLY AN APP FROM THE DIRECTORY IS CONFIRMED. Its account is held by the service that signed the
   * person in, so the window asks that service whether it is there. An app OpenBot signs the person
   * in to itself (a catalogue app, or a server added by its address) is recorded by OpenBot's own
   * sign-in page before the person is even back, and there is nothing to confirm: asking was refused
   * as "That app doesn't connect this way." after every one of those sign-ins, though each had
   * connected. Where the list of apps can't be read, every consent is confirmed, as before.
   */
  const apps = await queryClient
    .fetchQuery(appsQueryOptions())
    .catch(() => null);
  const confirms = waiting.filter(
    ([serverId]) =>
      apps === null ||
      apps.some((app) => app.id === serverId && fromDirectory(app)),
  );
  // A refusal is not the window's to report: the lists read again say whether it is connected.
  const answers = await Promise.allSettled(
    confirms.map(([, entry]) => entry.confirm()),
  );
  /*
   * EMBEDDED, ASKED AGAIN UNTIL IT IS THERE. The sign-in ran in a tab of the same browser, and the
   * person may come back to the host page before they finish there: asked then, the vendor says not
   * yet, and nothing asked again once they did finish. So a consent not answered connected waits for
   * the next return, until its time is up. OpenBot Desktop's window is left as it was: its consent ran
   * in another app, and coming back to the window is the end of it.
   */
  if (embedConfig() !== undefined) {
    const now = Date.now();
    confirms.forEach(([serverId, entry], index) => {
      const answer = answers[index];
      // A press for the same app made meanwhile is the newer one, and stays.
      if (
        answer &&
        !connected(answer) &&
        entry.until > now &&
        !pending.has(serverId)
      )
        pending.set(serverId, entry);
    });
    if (pending.size > 0) {
      client = queryClient;
      listen();
    }
  }
  await queryClient.invalidateQueries({ queryKey: pluginKeys.all });
}
