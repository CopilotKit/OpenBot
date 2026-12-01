import {
  mutationOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import { passwordKeys, type SignInStatus } from "@/lib/passwords/queries";
import { invokeDesktop } from "./queries";
import { desktopShell } from "./shell";

/**
 * FILLING A SIGN-IN FROM 1PASSWORD, THROUGH OPENBOT DESKTOP. The desktop app does the whole fill itself: its
 * `onepassword_fill` command (desktop/src-tauri/src/desktop_page.rs) runs the fill in
 * desktop/src-tauri/src/onepassword/fill.rs. It reads the request's site from the server, asks the person in its own
 * window, offers only the matching logins, confirms, and submits the login without saving it. The page only asks
 * whether it can, and hands it a sign-in request's id; it never chooses the site, and never sees a username or a
 * password.
 */

export const onePasswordKeys = {
  available: ["desktop", "onepassword"] as const,
};

/** How the sign-in went, as the desktop answers it (`onepassword::fill::Filled`): all the page ever gets back. */
export type OnePasswordFilled = {
  status: SignInStatus;
  outcome: string | null;
};

/** What the form says when the desktop refused with no words of its own. */
const NOT_FILLED = "Nothing was filled from 1Password.";

/**
 * Whether a refusal is Tauri's for a command the desktop app doesn't have: "openbot-desktop.<command> not allowed.
 * Command not found" (tauri/src/ipc/authority.rs), or "Command <command> not found" from the webview. That is a
 * desktop app from before 1Password fills.
 */
function isUnknownCommand(refusal: unknown): boolean {
  const said =
    typeof refusal === "string"
      ? refusal
      : refusal instanceof Error
        ? refusal.message
        : "";
  return /\b(command|plugin)\b[^.]*\bnot found\b/i.test(said);
}

/**
 * Whether this window can fill a sign-in from 1Password. False in a browser, in a desktop app without the command,
 * and when the desktop says it can't. Asked once for the page's life: the desktop's answer comes from how it was
 * built and the computer it runs on, and never from 1Password itself, so it doesn't change while the page shows.
 * Any other refusal (a permission the window lacks, say) is logged and is a failed read, not a no kept for good.
 */
export function onePasswordAvailableQueryOptions() {
  return queryOptions({
    queryKey: onePasswordKeys.available,
    queryFn: async (): Promise<boolean> => {
      if (desktopShell() === null) return false;
      try {
        const answer = await invokeDesktop<{ available?: boolean } | null>(
          "onepassword_available",
        );
        return answer?.available === true;
      } catch (error) {
        if (isUnknownCommand(error)) return false;
        console.warn(
          "[1password] OpenBot Desktop refused to say whether it can fill from 1Password.",
          error,
        );
        throw error instanceof Error
          ? error
          : new Error(String(error), { cause: error });
      }
    },
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
}

/** The desktop fills request `id` itself. The page sends only the id and gets back only how it went. */
export function fillFromOnePasswordMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (id: string): Promise<OnePasswordFilled> => {
      try {
        return await invokeDesktop<OnePasswordFilled>("onepassword_fill", {
          signInRequestId: id,
        });
      } catch (error) {
        // Tauri rejects with the desktop's sentence as a plain string. The form's `failureSaid` reads an Error's
        // message, so the sentence goes in one; a refusal with no words says nothing was filled. Either way the
        // refusal as it came stays on as the cause.
        if (error instanceof Error) throw error;
        throw new Error(
          typeof error === "string" && error.trim() ? error : NOT_FILLED,
          { cause: error },
        );
      }
    },
    // Every password query, as the form's other answers do: the request itself and the list of open ones.
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: passwordKeys.all }),
  });
}
