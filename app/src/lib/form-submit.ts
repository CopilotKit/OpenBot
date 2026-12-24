import { ClientError } from "@/lib/client";

/**
 * Submit a form whose refusal is said on the form. Every form in the app submits through this.
 *
 * WHY IT EXISTS. TanStack Form's `handleSubmit` rethrows whatever its `onSubmit` threw (form-core's
 * `FormApi.handleSubmit`: `catch (err) { … throw err }`), and an `onSubmit` that awaits
 * `mutateAsync` throws the server's refusal. TanStack Query hands that rejection to the caller to
 * handle ("with mutateAsync you have to handle errors yourself"). A form that called
 * `form.handleSubmit()` and left the promise alone showed the refusal under its fields from the
 * mutation's `error` and ALSO threw it into the page, where it was reported as the app breaking:
 * production's "ClientError: Couldn't find tools called google-drive/…" from the skill editor.
 *
 * WHAT IS KEPT. A `ClientError` is the server answering no; the form says it, and the server records
 * its own faults. Anything else (a bug in the form's own code, a request that never left) is
 * rethrown, so it is still reported as before.
 */
export function submitForm(form: {
  handleSubmit: () => Promise<unknown>;
}): Promise<void> {
  return form.handleSubmit().then(
    () => undefined,
    (error: unknown) => {
      if (error instanceof ClientError) return;
      throw error;
    },
  );
}
