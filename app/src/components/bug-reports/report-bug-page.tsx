import { useMutation } from "@tanstack/react-query";
import {
  Link,
  type LinkOptions,
  type LinkProps,
  useLocation,
  useRouter,
} from "@tanstack/react-router";
import { useId, useRef, useState } from "react";
import { messageHash } from "@/components/channels/landing-message";
import {
  IconCircleCheck,
  IconFileText,
  IconPhoto,
  IconX,
} from "@/components/icons";
import { PageCard, PageRows, PageShell } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import type { BugReport } from "@/lib/api/generated/model";
import { idempotencyKey } from "@/lib/api/request";
import {
  ATTACHMENT_ACCEPT,
  ATTACHMENT_HINT,
  addAttachments,
  fileSize,
  MAX_ATTACHMENTS,
} from "@/lib/bug-reports/attachments";
import {
  type BugReportInput,
  createBugReportMutationOptions,
} from "@/lib/bug-reports/mutations";
import { reportName } from "@/lib/bug-reports/words";
import { useConversationBackLabel } from "@/lib/channels/conversation-name";
import { useOffersBugReports } from "@/lib/deployment/queries";
import { leaveFor, useBackTo } from "@/lib/history-trail";
import { failureSaid } from "@/lib/load-failure";

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** Kept on this navigation entry so the stack never goes in the URL. */
    reportError?: { summary: string; details: string };
  }
}

/** The most either text field takes, as the server does. */
export const MAX_TEXT = 4000;

/**
 * Report a bug: what went wrong, what the person expected, and a screenshot or a file if they have
 * one. Nothing else to fill in. OpenBot adds its version and the app's recent failed requests itself
 * (lib/bug-reports/mutations.ts), and the server adds the rest. The report goes to CopilotKit and
 * nowhere else, and OpenBot keeps no copy to list, so once sent the screen says where it went and
 * CopilotKit's issue for it. Where bug reporting is switched off, the screen says so in place of
 * the form, under the title alone.
 *
 * Help carries the source page. The error screen also supplies a summary and a text attachment
 * that the person can inspect or remove before sending. A reply's report also carries the reply
 * (`at`). With a source page, Back and Cancel go back to it, to the reply where there is one, and so
 * does a sent report, with a toast saying it went.
 */
export function ReportBugPage({
  at,
  back: backTo,
  from,
}: {
  at?: string;
  /** Where the way back goes when it is not `from` (Settings, Help). */
  back?: string;
  from?: string;
}) {
  const router = useRouter();
  /*
   * The way back to where Report a bug was chosen: the Back bar, Cancel, and Send once it is sent.
   * FOUND ON A DOGFOOD OF 1.2.14: opened from a reply, the screen had only Send report, and the
   * person had to pick something in the sidebar to leave it. Each assistant has a report open over
   * the conversation, closed by its X or Cancel, and the person is still at the reply after
   * sending; a screen here (the layout skill, "Screens, Not Dialogs"), so it goes back to the reply.
   */
  // Only a page of this app: the address is the person's to edit, and Back must never leave it.
  const backPath = isAppPath(backTo) ? backTo : from;
  const back = isAppPath(backPath)
    ? ({
        to: backPath,
        hash: at && backPath === from ? messageHash(at) : undefined,
      } as unknown as LinkProps)
    : undefined;
  const backLabel = useBackLabel(backPath);
  const create = useMutation({
    ...createBugReportMutationOptions(),
    onSuccess: (report) => {
      if (!back) return;
      // Said where the person is going back to, as the assistants say it: a toast, not a page.
      toast.add({
        type: "success",
        title: sentHeading(report),
        description: sentWords(report),
      });
      leaveFor(router, back as LinkOptions);
    },
  });
  const sourceError = useLocation({
    select: (location) => location.state.reportError,
  });
  const [anotherReport, setAnotherReport] = useState(false);
  const offered = useOffersBugReports();
  /* With somewhere to go back to, a sent report goes back there; the card is for a report opened on its own. */
  const sent = back ? undefined : create.data;
  // Where reporting is off, the page doesn't invite a report the next line says can't be sent.
  const off = !offered && !sent;
  return (
    <PageShell
      backButton={back ? { label: backLabel, linkProps: back } : undefined}
      description={
        off
          ? undefined
          : "Tell OpenBot by CopilotKit what went wrong, and they'll look into it."
      }
      title="Report a bug"
    >
      {off ? (
        <PageCard>
          <p className="text-muted-foreground text-sm">
            Bug reporting is turned off for this OpenBot.
          </p>
        </PageCard>
      ) : sent ? (
        /* In the card the form was in, so the answer reads as the form's own. */
        <PageCard
          footer={
            <Button
              onClick={() => {
                setAnotherReport(true);
                create.reset();
              }}
              variant="outline"
            >
              Report another bug
            </Button>
          }
        >
          <div className="flex items-start gap-3" role="status">
            <IconCircleCheck className="mt-0.5 size-4 shrink-0 text-success" />
            <div className="flex flex-col gap-1">
              <h2 className="font-medium text-sm">{sentHeading(sent)}</h2>
              <p className="text-muted-foreground text-sm">{sentWords(sent)}</p>
            </div>
          </div>
        </PageCard>
      ) : (
        <ReportForm
          back={back}
          from={anotherReport && sourceError ? undefined : from}
          sourceError={anotherReport ? undefined : sourceError}
          onSend={(input) => create.mutate(input)}
          error={create.error}
          sending={create.isPending}
        />
      )}
    </PageShell>
  );
}

/**
 * Where the report went, as the server says. An OpenBot from before reports went to CopilotKit
 * answers no `sentTo`: it kept the report itself, under its number.
 */
function sentHeading(sent: BugReport): string {
  return sent.sentTo === "copilotkit"
    ? "Sent to OpenBot by CopilotKit"
    : `${reportName(sent.number)} is sent`;
}

function isAppPath(path: string | undefined): path is string {
  return (
    path?.startsWith("/") === true &&
    !path.startsWith("//") &&
    !path.includes("\\") &&
    path !== "/report-a-bug"
  );
}

function sentWords(sent: BugReport): string {
  return sent.issue
    ? `The OpenBot team will look into it. Its reference is ${sent.issue}.`
    : "The OpenBot team will look into it.";
}

/**
 * What the Back bar calls the page it goes back to: a conversation by its name, as the sidebar
 * lists it; any other page, Back.
 */
function useBackLabel(from: string | undefined): string {
  return useConversationBackLabel(from) ?? "Back";
}

/** Cancel: back where Report a bug was chosen, as the Back bar goes. */
function CancelButton({ back }: { back: LinkProps }) {
  const backTo = useBackTo(back as LinkOptions);
  return (
    <Button
      render={(props) => (
        <Link
          {...back}
          {...props}
          onClick={(event) => {
            backTo?.(event);
            props.onClick?.(event);
          }}
        />
      )}
      variant="outline"
    >
      Cancel
    </Button>
  );
}

function ReportForm({
  back,
  error,
  from,
  onSend,
  sending,
  sourceError,
}: {
  back: LinkProps | undefined;
  error: Error | null;
  from: string | undefined;
  onSend: (input: BugReportInput) => void;
  sending: boolean;
  sourceError?: { summary: string; details: string };
}) {
  const ids = useId();
  const [whatHappened, setWhatHappened] = useState(sourceError?.summary ?? "");
  const [expected, setExpected] = useState("");
  const [diagnosticFile] = useState(() =>
    sourceError
      ? new File([sourceError.details], "error-details.txt", {
          type: "text/plain",
        })
      : undefined,
  );
  const [files, setFiles] = useState<File[]>(
    diagnosticFile ? [diagnosticFile] : [],
  );
  const [refused, setRefused] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  /*
   * One key for the report as it stands: pressing Send again after a send that got no answer sends
   * the same key, so the server makes the report once. Any change makes it another report.
   */
  const [key, setKey] = useState(idempotencyKey);
  const changed = () => setKey(idempotencyKey());
  const picker = useRef<HTMLInputElement>(null);

  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (!whatHappened.trim()) {
          setMissing(true);
          return;
        }
        onSend({
          whatHappened,
          expected,
          pageUrl: from,
          attachments: files,
          idempotencyKey: key,
        });
      }}
    >
      <PageCard
        footer={
          <>
            {back ? <CancelButton back={back} /> : null}
            <Button disabled={sending} type="submit">
              {sending ? "Sending…" : "Send report"}
            </Button>
          </>
        }
      >
        <FieldGroup>
          <Field data-invalid={missing || undefined}>
            <FieldLabel htmlFor={`${ids}-what`}>What went wrong</FieldLabel>
            <Textarea
              aria-invalid={missing || undefined}
              id={`${ids}-what`}
              maxLength={MAX_TEXT}
              name="whatHappened"
              onChange={(event) => {
                setWhatHappened(event.target.value);
                changed();
                if (event.target.value.trim()) setMissing(false);
              }}
              placeholder="I asked my Bot to draft an email and it stopped halfway."
              required
              rows={4}
              value={whatHappened}
            />
            {missing ? <FieldError>Say what went wrong.</FieldError> : null}
          </Field>
          <Field>
            <FieldLabel htmlFor={`${ids}-expected`}>
              What did you expect
            </FieldLabel>
            <Textarea
              id={`${ids}-expected`}
              maxLength={MAX_TEXT}
              name="expected"
              onChange={(event) => {
                setExpected(event.target.value);
                changed();
              }}
              placeholder="Optional"
              rows={3}
              value={expected}
            />
          </Field>
          {/*
           * Not marked invalid when a file is refused: that turns the whole field red, the files
           * already added with it. The refusal says itself, under the button.
           */}
          <Field>
            <FieldLabel htmlFor={`${ids}-files`}>
              Add a screenshot or file
            </FieldLabel>
            <FieldDescription>{ATTACHMENT_HINT}</FieldDescription>
            <input
              accept={ATTACHMENT_ACCEPT}
              className="sr-only"
              id={`${ids}-files`}
              multiple
              onChange={(event) => {
                const picked = [...(event.target.files ?? [])];
                // The same file can be picked again after it was removed.
                event.target.value = "";
                const next = addAttachments(files, picked);
                setFiles(next.files);
                setRefused(next.refused);
                changed();
              }}
              ref={picker}
              tabIndex={-1}
              type="file"
            />
            {files.length > 0 ? (
              <PageRows>
                {files.map((file, index) => (
                  <div key={`${file.name}-${file.size}-${file.lastModified}`}>
                    {index > 0 ? <Separator /> : null}
                    <Item size="sm">
                      <ItemMedia variant="icon">
                        {file.type.startsWith("image/") ? (
                          <IconPhoto />
                        ) : (
                          <IconFileText />
                        )}
                      </ItemMedia>
                      <ItemContent>
                        <ItemTitle className="break-all">{file.name}</ItemTitle>
                        <ItemDescription>{fileSize(file.size)}</ItemDescription>
                        {file === diagnosticFile && sourceError && (
                          <details className="text-sm">
                            <summary className="cursor-pointer">
                              View error details
                            </summary>
                            <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words text-xs">
                              {sourceError.details}
                            </pre>
                          </details>
                        )}
                      </ItemContent>
                      <ItemActions>
                        <Button
                          aria-label={`Remove ${file.name}`}
                          onClick={() => {
                            setFiles(files.filter((one) => one !== file));
                            setRefused(null);
                            changed();
                          }}
                          size="icon-sm"
                          type="button"
                          variant="ghost"
                        >
                          <IconX />
                        </Button>
                      </ItemActions>
                    </Item>
                  </div>
                ))}
              </PageRows>
            ) : null}
            <div>
              <Button
                disabled={files.length >= MAX_ATTACHMENTS}
                onClick={() => picker.current?.click()}
                size="sm"
                type="button"
                variant="outline"
              >
                Choose a file
              </Button>
            </div>
            {refused ? <FieldError>{refused}</FieldError> : null}
          </Field>
        </FieldGroup>
        <p className="mt-6 text-muted-foreground text-sm">
          OpenBot adds the technical details itself, such as its version and
          recent errors. None of your messages are sent.
        </p>
        {error ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {failureSaid(error)}
          </p>
        ) : null}
      </PageCard>
    </form>
  );
}
