import { useMutation, useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";
import {
  IconArrowLeft,
  IconCheck,
  IconDeviceMobileMessage,
  IconExternalLink,
  IconKey,
  IconLoader2,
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
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { ClientError } from "@/lib/client";
import {
  computerPanelOnScreen,
  driveComputer,
} from "@/lib/computers/panel-view";
import { takeComputerFor } from "@/lib/computers/use-control";
import { useOffersSignInBackToForm } from "@/lib/deployment/queries";
import {
  fillFromOnePasswordMutationOptions,
  onePasswordAvailableQueryOptions,
} from "@/lib/desktop/onepassword";
import { failureSaid } from "@/lib/load-failure";
import {
  backToSignInFormMutationOptions,
  cancelSignInMutationOptions,
  checkSignInMutationOptions,
  confirmSavedLoginMutationOptions,
  finishSignInMutationOptions,
  submitSignInCodeMutationOptions,
  submitSignInMutationOptions,
  takeOverSignInMutationOptions,
} from "@/lib/passwords/mutations";
import {
  FINAL_SIGN_IN,
  type SignInRequest,
  signInRequestQueryOptions,
  signInSite,
} from "@/lib/passwords/queries";
import { queryClient } from "@/query-client";

/**
 * How often an approval waiting on the person's phone is looked at again. The sites' own "check your
 * phone" pages move on by themselves once the sign-in is approved; this does the same.
 */
const APPROVAL_CHECK_MS = 5_000;

/** The statuses the login form answers. Any other open status, one added later included, has a step of its own. */
const LOGIN_STEP = ["pending", "filling"];

/** The code step's heading and sentence, by where the site sent the code. */
function codeStepWords(
  site: string,
  channel: string | null | undefined,
): { title: string; description: string } {
  switch (channel) {
    case "email":
      return {
        title: `Enter the code ${site} emailed you`,
        description:
          "Check your email for the code, then enter it here to finish signing in.",
      };
    case "sms":
      return {
        title: `Enter the code ${site} texted you`,
        description:
          "Check your text messages for the code, then enter it here to finish signing in.",
      };
    case "app":
      return {
        title: "Enter the code from your authenticator app",
        description: `Open your authenticator app and enter the code it shows for ${site}.`,
      };
    default:
      return {
        title: "Enter the verification code",
        description:
          "The site sent a verification code. Enter it to finish signing in.",
      };
  }
}

/** The step the site asked for while the request is `approval_required`, read tolerantly. */
function approvalKind(request: SignInRequest): "link" | "approve" | "other" {
  const kind = request.challenge?.kind;
  return kind === "link" || kind === "approve" ? kind : "other";
}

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
 * its own, cleared from state the same way. The code step says where the code went when the server
 * read it from the page (`challenge.channel`): an email, a text, or an authenticator app.
 *
 * Some sites ask for something other than a code once they have the password (`approval_required`):
 * open a sign-in link they emailed, which has to open in the Bot's browser, so the person pastes it
 * here and the server opens it there; or approve the sign-in on their phone, which this form waits
 * for, looking again every few seconds. A step this app doesn't know yet asks the person to do it
 * and say so, or to take over.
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
  const backToForm = useMutation(backToSignInFormMutationOptions(queryClient));
  const offersBackToForm = useOffersSignInBackToForm();
  const cancel = useMutation(cancelSignInMutationOptions(queryClient));
  // "I've approved it", "I've done it" and the pasted link: the person's own press.
  const check = useMutation(checkSignInMutationOptions(queryClient));
  // The quiet look every few seconds while an approval waits. Its own, so a still-waiting answer or a
  // failed look never shows as the person's error, nor switches their buttons off.
  const lookAgain = useMutation(checkSignInMutationOptions(queryClient));
  const onePassword = useQuery(onePasswordAvailableQueryOptions());
  const fillFromOnePassword = useMutation(
    fillFromOnePasswordMutationOptions(queryClient),
  );
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [link, setLink] = useState("");
  const [save, setSave] = useState(false);
  /** "Open the Bot's browser" on its way: the wheel being taken before the screen opens. */
  const [opening, setOpening] = useState(false);
  // Absent where the form is drawn without the app's router (its tests): only the Bot's own page needs it.
  const router = useRouter({ warn: false });
  const id = useId();

  /*
   * WAITING ON THE PERSON'S PHONE MOVES ON BY ITSELF. While the site waits for the sign-in to be
   * approved on another device, the Bot's page is looked at again every few seconds, as the sites'
   * own "check your phone" pages do. Only one look at a time, none while the person's own press is
   * on its way, and none once the request has left this step or the form is gone.
   */
  const approving =
    request.data?.status === "approval_required" &&
    approvalKind(request.data) === "approve";
  const looks = useRef({ lookAgain, check });
  looks.current = { lookAgain, check };
  useEffect(() => {
    if (!approving) return;
    const timer = setInterval(() => {
      const { lookAgain, check } = looks.current;
      if (lookAgain.isPending || check.isPending) return;
      lookAgain.mutate({ id: requestId });
    }, APPROVAL_CHECK_MS);
    return () => clearInterval(timer);
  }, [approving, requestId]);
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
    backToForm,
    cancel,
    check,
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

  /*
   * TAKING OVER PUTS THE PERSON AT THE WHEEL OF THE BOT'S BROWSER, IN ONE PRESS. ChatGPT's "Take over browser",
   * Gemini's "Take control" and Chrome's "Take over task" each open the agent's live browser with the person
   * driving it, and handing it back is how they say they are done. Here the press used to stop on a step of its
   * own ("Sign in by hand"), whose "Open the Bot's browser" showed a small picture beside the conversation with
   * "Take control" still to press, while "I've signed in" stayed in a dialog the person had closed (Sam, 10
   * December, OpenBot Desktop; the web app did the same). Now the press takes the wheel for the sign-in's own
   * request, so handing it back finishes the sign-in, and opens the Bot's browser full size where the person is:
   * beside the conversation, or on the Bot's own page where there is no conversation (a sign-in opened from a
   * link). The screen there says "I've signed in" in place of "Hand back" (`useSignInAtWheel`).
   */
  const handOver = async (taken: SignInRequest) => {
    await takeComputerFor(taken.botId, taken.controlRequestId);
    const panel = computerPanelOnScreen(taken.botId);
    driveComputer(taken.botId);
    if (panel) onOpenBrowser?.();
    else
      void router?.navigate({
        to: "/bot",
        search: { agent: taken.botId, watch: true },
      });
  };
  const takeOverNow = () => {
    pressing(takeOver);
    takeOver.mutate(requestId, {
      onSuccess: (taken) => {
        if (taken.status === "taken_over") void handOver(taken);
      },
    });
  };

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

  const site = signInSite(data.origin);
  /** Said under a step's fields: the answer pressed last, or else why the request stands where it does. */
  const stepAlert =
    failure || data.outcome ? (
      <p className="text-destructive text-sm" role="alert">
        {failure ? failureSaid(failure) : data.outcome}
      </p>
    ) : null;
  const cancelButton = (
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
  );
  const takeOverButton = (
    <Button
      size="sm"
      type="button"
      variant="outline"
      disabled={busy}
      onClick={takeOverNow}
    >
      <IconPointer />
      Take over to finish
    </Button>
  );

  if (data.status === "approval_required") {
    const kind = approvalKind(data);
    if (kind === "link")
      return (
        <PageSection
          className={section}
          title={`Open the link ${site} emailed you`}
          description={`${site} sent you an email with a sign-in link. It has to open in the Bot's browser. Copy the link from the email and paste it here.`}
        >
          <form
            className="mt-4 flex flex-col gap-3"
            autoComplete="off"
            onSubmit={(event) => {
              event.preventDefault();
              const value = link.trim();
              if (!value) return;
              pressing(check);
              check.mutate(
                { id: requestId, link: value },
                // Cleared whatever happened: a sign-in link is good once, like a code.
                { onSettled: () => setLink("") },
              );
            }}
          >
            <label
              className="flex flex-col gap-1 text-sm"
              htmlFor={`${id}-link`}
            >
              Sign-in link
              <Input
                id={`${id}-link`}
                autoComplete="off"
                inputMode="url"
                name="link"
                type="url"
                required
                autoFocus
                spellCheck={false}
                placeholder={`https://${site}/…`}
                value={link}
                onChange={(event) => setLink(event.target.value)}
              />
            </label>
            {stepAlert}
            <div className="flex flex-wrap justify-end gap-2">
              {cancelButton}
              {takeOverButton}
              <Button size="sm" type="submit" disabled={busy || !link.trim()}>
                <IconExternalLink />
                {check.isPending ? "Opening…" : "Open in the Bot's browser"}
              </Button>
            </div>
          </form>
        </PageSection>
      );
    if (kind === "approve") {
      const byEmail = data.challenge?.channel === "email";
      return (
        <PageSection
          className={section}
          title={
            byEmail
              ? "Approve the sign-in from your email"
              : "Approve the sign-in on your phone"
          }
          description={
            byEmail
              ? `${site} emailed you a request to approve this sign-in. Approve it, and the Bot carries on by itself.`
              : `${site} sent a request to approve this sign-in. Approve it on your phone, and the Bot carries on by itself.`
          }
        >
          <Item className="mt-4" size="sm" variant="muted">
            <ItemMedia variant="icon">
              <IconDeviceMobileMessage />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>Waiting for your approval</ItemTitle>
              <ItemDescription>
                Checks every few seconds until you approve.
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <IconLoader2
                aria-hidden
                className="size-4 text-muted-foreground motion-safe:animate-spin"
              />
            </ItemActions>
          </Item>
          {stepAlert ? <div className="mt-3">{stepAlert}</div> : null}
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            {cancelButton}
            {takeOverButton}
            <Button
              size="sm"
              disabled={busy}
              onClick={() => {
                pressing(check);
                check.mutate({ id: requestId });
              }}
            >
              <IconCheck />
              {check.isPending ? "Checking…" : "I've approved it"}
            </Button>
          </div>
        </PageSection>
      );
    }
    // A step this app doesn't know yet: the person does it, then says so, or takes over.
    return (
      <PageSection
        className={section}
        title={`Finish the step ${site} asked for`}
        description={`${site} asked for one more step to finish signing in. Do it, then choose I've done it. Or take over the Bot's browser and finish it there.`}
      >
        {stepAlert ? <div className="mt-3">{stepAlert}</div> : null}
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          {cancelButton}
          {takeOverButton}
          <Button
            size="sm"
            disabled={busy}
            onClick={() => {
              pressing(check);
              check.mutate({ id: requestId });
            }}
          >
            <IconCheck />
            {check.isPending ? "Checking…" : "I've done it"}
          </Button>
        </div>
      </PageSection>
    );
  }

  if (data.status === "code_required") {
    const words = codeStepWords(site, data.challenge?.channel);
    return (
      <PageSection
        className={section}
        title={words.title}
        description={words.description}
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
          {stepAlert}
          <div className="flex flex-wrap justify-end gap-2">
            {cancelButton}
            {takeOverButton}
            <Button size="sm" type="submit" disabled={busy || !code.trim()}>
              <IconShieldCheck />
              {submitCode.isPending ? "Checking…" : "Finish signing in"}
            </Button>
          </div>
        </form>
      </PageSection>
    );
  }

  if (data.status === "taken_over") {
    /*
     * Seen when the sign-in was handed to the person without their press (the site signs in with Google, or asked
     * for a step nothing here knows), or when they come back to it. "Open the Bot's browser" does what "Take over
     * to sign in" does (`handOver`): the wheel in their hands, the Bot's browser full size where they are. The
     * conversation stays; only a sign-in on its own page, with no panel, goes to the Bot's page (#3168).
     */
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
        {/*
         * THE WAY BACK. Taking over used to be a one-way door: a person who chose it, by mistake or
         * to look, could only sign in by hand or cancel the Bot's sign-in. Every agent that hands its
         * browser over lets the person give it back and carry on another way, so this returns the
         * request to the private form, at the step it was taken from, and takes the Bot's browser
         * back from them. A quiet link under the words, so the three answers keep their one row.
         * Only where the server offers it.
         */}
        {offersBackToForm ? (
          <Button
            className="mt-2 h-auto px-0"
            size="sm"
            variant="link"
            disabled={busy}
            onClick={() => {
              pressing(backToForm);
              backToForm.mutate(requestId);
            }}
          >
            <IconArrowLeft />
            {backToForm.isPending ? "Going back…" : "Back to private sign-in"}
          </Button>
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
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => {
              pressing(finish);
              finish.mutate(requestId);
            }}
          >
            {finish.isPending ? "Finishing…" : "I've signed in"}
          </Button>
          <Button
            size="sm"
            disabled={busy || opening}
            onClick={() => {
              setOpening(true);
              void handOver(data).finally(() => setOpening(false));
            }}
          >
            <IconPointer />
            Open the Bot's browser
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
   * A STATUS THIS APP DOESN'T KNOW YET is still open (only FINAL_SIGN_IN ends a sign-in), and the
   * login form is the wrong answer to it: the site may already have the password. The person can take
   * the Bot's browser over and finish there, or cancel, until a newer app has a step for it.
   */
  if (!LOGIN_STEP.includes(data.status))
    return (
      <PageSection
        className={section}
        title={`Finish signing in to ${site}`}
        description={`${site} is waiting on one more step. Take over the Bot's browser to finish signing in there.`}
      >
        {stepAlert ? <div className="mt-3">{stepAlert}</div> : null}
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          {cancelButton}
          {takeOverButton}
        </div>
      </PageSection>
    );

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
              onClick={takeOverNow}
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
