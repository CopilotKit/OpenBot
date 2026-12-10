import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useId, useState } from "react";
import {
  IconKey,
  IconLock,
  IconPointer,
  IconShieldCheck,
} from "@/components/icons";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { ClientError } from "@/lib/client";
import {
  computerPanelOnScreen,
  showComputerView,
} from "@/lib/computers/panel-view";
import {
  fillFromOnePasswordMutationOptions,
  onePasswordAvailableQueryOptions,
} from "@/lib/desktop/onepassword";
import { failureSaid } from "@/lib/load-failure";
import {
  cancelSignInMutationOptions,
  confirmSavedLoginMutationOptions,
  finishSignInMutationOptions,
  submitSignInCodeMutationOptions,
  submitSignInMutationOptions,
  takeOverSignInMutationOptions,
} from "@/lib/passwords/mutations";
import {
  FINAL_SIGN_IN,
  signInRequestQueryOptions,
} from "@/lib/passwords/queries";
import { queryClient } from "@/query-client";

/**
 * The private sign-in form.
 *
 * Outside the conversation on purpose: what is typed here goes to the server in one request and from
 * there straight into the Bot's browser. It is never a chat message, a tool argument or a tool
 * result, so the model never sees it, and the transcript never holds it. The password lives in this
 * component's state until the server answers the request, and is cleared then, not before.
 *
 * Four answers: type a login, confirm a saved one, take over the browser, or decline. Inside OpenBot
 * Desktop that can, a fifth: fill from 1Password. The desktop does that fill itself; this form hands
 * it the request's id alone, never a login, then reads the request again and shows where it stands.
 *
 * A verification code is never asked for here up front. If the site, once it has the password, sends
 * one, the server reports `code_required` and this form asks for that code alone, then sends it on
 * its own, cleared from state the same way.
 */
export function SignInForm({
  requestId,
  inDialog = false,
  onOpenBrowser,
}: {
  requestId: string;
  /** Drawn in the chat's sign-in dialog rather than on the page of its own. */
  inDialog?: boolean;
  /** The Bot's browser was opened beside the conversation: the dialog steps out of its way. */
  onOpenBrowser?: () => void;
}) {
  const request = useQuery({
    ...signInRequestQueryOptions(requestId),
    // Polled so a takeover finishing elsewhere, or the request expiring, shows here.
    refetchInterval: (query) =>
      query.state.data && FINAL_SIGN_IN.includes(query.state.data.status)
        ? false
        : 3_000,
  });
  const submit = useMutation(submitSignInMutationOptions(queryClient));
  const submitCode = useMutation(submitSignInCodeMutationOptions(queryClient));
  const confirmSaved = useMutation(
    confirmSavedLoginMutationOptions(queryClient),
  );
  const takeOver = useMutation(takeOverSignInMutationOptions(queryClient));
  const finish = useMutation(finishSignInMutationOptions(queryClient));
  const cancel = useMutation(cancelSignInMutationOptions(queryClient));
  const onePassword = useQuery(onePasswordAvailableQueryOptions());
  const fillFromOnePassword = useMutation(
    fillFromOnePasswordMutationOptions(queryClient),
  );
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [save, setSave] = useState(false);
  const id = useId();
  /*
   * In a dialog the sections stack in its body's own 16px rhythm. The 48px a page puts above each
   * section, to keep unrelated decisions apart, left the dialog mostly empty space above each heading.
   */
  const section = inDialog ? "mt-0" : undefined;

  if (request.isPending) return null;
  if (request.error)
    return (
      <p className="text-destructive text-sm" role="alert">
        {failureSaid(request.error)}
      </p>
    );
  const data = request.data;
  const answers = [
    submit,
    submitCode,
    confirmSaved,
    takeOver,
    finish,
    cancel,
    fillFromOnePassword,
  ];
  const busy = answers.some((answer) => answer.isPending);
  /*
   * Only the answer pressed last speaks. A mutation keeps its error until it runs again, so pressing
   * one clears the others' first: an old refusal would otherwise hide the new one, or follow the
   * person onto the code step or the take-over step.
   */
  const pressing = (pressed: { reset: () => void }) => {
    for (const answer of answers) if (answer !== pressed) answer.reset();
  };
  const failure = answers.find((answer) => answer.error)?.error ?? null;

  if (FINAL_SIGN_IN.includes(data.status))
    return (
      <PageSection
        className={section}
        title={data.status === "signed_in" ? "Signed in" : "Closed"}
      >
        <p className="text-muted-foreground text-sm">
          {data.outcome ?? "This sign-in has ended."}
        </p>
      </PageSection>
    );

  if (data.status === "code_required")
    return (
      <PageSection
        className={section}
        title="Enter the verification code"
        description="The site sent a verification code. Enter it to finish signing in."
      >
        <form
          className="mt-4 flex flex-col gap-3"
          autoComplete="off"
          onSubmit={(event) => {
            event.preventDefault();
            const value = code.trim();
            if (!value) return;
            pressing(submitCode);
            submitCode.mutate(
              { id: requestId, code: value },
              // Cleared whatever happened: a code is good once, and a wrong one is retyped.
              { onSettled: () => setCode("") },
            );
          }}
        >
          <label className="flex flex-col gap-1 text-sm" htmlFor={`${id}-code`}>
            Verification code
            <Input
              id={`${id}-code`}
              autoComplete="one-time-code"
              inputMode="numeric"
              name="code"
              required
              autoFocus
              value={code}
              onChange={(event) => setCode(event.target.value)}
            />
          </label>
          {failure || data.outcome ? (
            <p className="text-destructive text-sm" role="alert">
              {failure ? failureSaid(failure) : data.outcome}
            </p>
          ) : null}
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              size="sm"
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                pressing(cancel);
                cancel.mutate(requestId);
              }}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => {
                pressing(takeOver);
                takeOver.mutate(requestId);
              }}
            >
              <IconPointer />
              Take over to finish
            </Button>
            <Button size="sm" type="submit" disabled={busy || !code.trim()}>
              <IconShieldCheck />
              {submitCode.isPending ? "Checking…" : "Finish signing in"}
            </Button>
          </div>
        </form>
      </PageSection>
    );

  if (data.status === "taken_over") {
    /*
     * THE BOT'S BROWSER OPENS WHERE THE PERSON IS. In a conversation, the Computer panel beside it
     * opens on the Bot's screen, where they take control; the conversation stays. It used to be a
     * link to the Bot's own page, which left the conversation mid-sign-in (and, on 1.2.13, crashed
     * on the way: #3168). Only a sign-in on its own page, with no panel, goes to the Bot's page.
     */
    const panel = computerPanelOnScreen(data.botId);
    /*
     * Why it was handed to the person, when the computer said ("<site> signs you in with Google"),
     * and a refusal of an answer here only when it says something else: the sign-in form's own
     * refusal is that same sentence, and was shown twice.
     */
    const refused =
      failure && failure.message !== data.outcome ? failureSaid(failure) : null;
    return (
      <PageSection
        className={section}
        title="Sign in by hand"
        description="Open the Bot's browser and sign in yourself. Then choose I've signed in and the Bot carries on."
      >
        {data.outcome ? (
          <p className="mt-2 text-muted-foreground text-sm">{data.outcome}</p>
        ) : null}
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              pressing(cancel);
              cancel.mutate(requestId);
            }}
          >
            Cancel
          </Button>
          {panel ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                showComputerView(data.botId, "screen");
                onOpenBrowser?.();
              }}
            >
              Open the Bot's browser
            </Button>
          ) : (
            <Button
              size="sm"
              variant="outline"
              render={
                <Link to="/bot" search={{ agent: data.botId, watch: true }} />
              }
            >
              Open the Bot's browser
            </Button>
          )}
          <Button
            size="sm"
            disabled={busy}
            onClick={() => {
              pressing(finish);
              finish.mutate(requestId);
            }}
          >
            {finish.isPending ? "Finishing…" : "I've signed in"}
          </Button>
        </div>
        {refused ? (
          <p className="mt-2 text-destructive text-sm" role="alert">
            {refused}
          </p>
        ) : null}
      </PageSection>
    );
  }

  /*
   * SAID ONCE, IN ONE PLACE, beside the buttons the person just pressed. A press the server refused
   * IS the request's newest outcome (it keeps that refusal as the outcome), so the outcome is not said
   * beside it: the two used to be drawn over the form and under it, kept apart only by comparing the
   * drawn refusal with the outcome's words, and the person read the same refusal twice (W.build, 9
   * December). A refusal that never reached the server (1Password, locked, in OpenBot Desktop) leaves
   * the outcome of the last attempt standing, so that one is said beside it.
   */
  const fromServer = failure instanceof ClientError;
  const outcome =
    data.outcome &&
    (!failure ||
      (!fromServer && failure.message.trim() !== data.outcome.trim()))
      ? data.outcome
      : null;
  return (
    <>
      {data.savedLogins.length > 0 ? (
        <PageSection
          className={section}
          title="Use a saved login"
          description={`Pick one to use it for this sign-in to ${data.origin}.`}
        >
          <PageRows>
            {data.savedLogins.map((login, index) => (
              <div key={login.id}>
                {index > 0 ? <Separator /> : null}
                <Item size="sm">
                  <ItemContent>
                    <ItemTitle>{login.username}</ItemTitle>
                    <ItemDescription>{data.origin}</ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <Button
                      size="sm"
                      disabled={busy}
                      onClick={() => {
                        pressing(confirmSaved);
                        confirmSaved.mutate({
                          id: requestId,
                          loginId: login.id,
                        });
                      }}
                    >
                      Confirm and sign in
                    </Button>
                  </ItemActions>
                </Item>
              </div>
            ))}
          </PageRows>
        </PageSection>
      ) : null}
      {onePassword.data === true ? (
        <PageSection
          className={section}
          title="Fill from 1Password"
          description={`OpenBot Desktop asks 1Password for your login for ${data.origin}. You pick it and confirm in OpenBot Desktop, and it goes straight into the Bot's browser.`}
        >
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => {
                pressing(fillFromOnePassword);
                fillFromOnePassword.mutate(requestId);
              }}
            >
              <IconKey />
              {fillFromOnePassword.isPending
                ? "Waiting for you in OpenBot Desktop…"
                : "Fill from 1Password"}
            </Button>
          </div>
        </PageSection>
      ) : null}
      <PageSection
        className={section}
        title="Enter your login"
        description="This goes straight into the Bot's browser. The Bot only learns whether it worked."
      >
        <form
          className="mt-4 flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!password) return;
            pressing(submit);
            submit.mutate(
              {
                id: requestId,
                input: {
                  ...(username ? { username } : {}),
                  password,
                  save,
                },
              },
              {
                // Cleared whatever happened: a failed attempt is retyped, never kept.
                onSettled: () => setPassword(""),
              },
            );
          }}
        >
          <label
            className="flex flex-col gap-1 text-sm"
            htmlFor={`${id}-username`}
          >
            Username or email
            <Input
              id={`${id}-username`}
              autoComplete="username"
              name="username"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
            />
          </label>
          <label
            className="flex flex-col gap-1 text-sm"
            htmlFor={`${id}-password`}
          >
            Password
            <Input
              id={`${id}-password`}
              autoComplete="current-password"
              name="password"
              type="password"
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </label>
          {data.passwordManager ? (
            <label
              className="flex items-center gap-2 text-sm"
              htmlFor={`${id}-save`}
            >
              <Checkbox
                id={`${id}-save`}
                checked={save}
                onCheckedChange={(checked) => setSave(checked === true)}
              />
              Save to Vault
            </label>
          ) : null}
          {outcome ? (
            <p className="text-destructive text-sm" role="alert">
              {outcome}
            </p>
          ) : null}
          {failure ? (
            <p className="text-destructive text-sm" role="alert">
              {failureSaid(failure)}
            </p>
          ) : null}
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              size="sm"
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                pressing(cancel);
                cancel.mutate(requestId);
              }}
            >
              Decline
            </Button>
            <Button
              size="sm"
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => {
                pressing(takeOver);
                takeOver.mutate(requestId);
              }}
            >
              <IconPointer />
              Take over to sign in
            </Button>
            <Button size="sm" type="submit" disabled={busy || !password}>
              <IconLock />
              {submit.isPending ? "Signing in…" : "Sign in"}
            </Button>
          </div>
        </form>
      </PageSection>
    </>
  );
}
