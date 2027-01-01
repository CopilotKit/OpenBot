import type { SharedUseApproval } from "@/lib/plugins/shared-use";

/*
 * WHO SOMETHING IS FOR, NEVER WIDER THAN CHOSEN BECAUSE A PAGE WAS STILL LOADING.
 *
 * Every form or press that sets who may use what it makes or turns on (a connector added by its
 * address, the audience a Bot uses a shared app account for) keeps two rules:
 *
 * - It always says who it is for, and until the person chooses, that is the narrowest audience it
 *   offers. Never left out for the server to decide: createApp reads a visibility left out as
 *   everyone for an admin, kept for apps released before a server could be just one person's, so
 *   a press that sent nothing while the page loaded added an admin's server for the whole
 *   organization.
 * - Its press waits for what decides the choice (the edition, the person's role, what is approved
 *   already): disabled and marked busy until then ({@link sendWhenLoaded}), so it never fires on a
 *   guess. TanStack Form's own guide holds a form until its data has loaded.
 *
 * The leaders start narrow too: `claude mcp add` is local scope by default, which "stays private to
 * you" (Claude Code), and a custom app in a ChatGPT workspace is a private draft until an admin
 * publishes it.
 */

/**
 * The control that sends, while what decides who it's for is still loading: disabled, and busy for
 * assistive technology. `disabled` is whatever else holds it (a write in flight, an empty field).
 */
export function sendWhenLoaded(
  loading: boolean,
  disabled = false,
): { disabled: boolean; "aria-busy": true | undefined } {
  return { disabled: loading || disabled, "aria-busy": loading || undefined };
}

/**
 * The narrowest audience a Bot uses a shared app account for: its owner alone. What the consent
 * starts at where what the Bot's sharing needs couldn't be read; the person widens it from there.
 */
export const NARROWEST_SHARED_APPROVAL: SharedUseApproval = {
  audience: "owner",
  outsideInput: false,
  members: [],
};
