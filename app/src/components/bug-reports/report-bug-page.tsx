import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useId, useRef, useState } from "react";
import {
  IconChevronRight,
  IconCircleCheck,
  IconFileText,
  IconPhoto,
  IconX,
} from "@/components/icons";
import {
  PageCard,
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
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
import {
  ATTACHMENT_ACCEPT,
  ATTACHMENT_HINT,
  addAttachments,
  fileSize,
  MAX_ATTACHMENTS,
} from "@/lib/bug-reports/attachments";
import { createBugReportMutationOptions } from "@/lib/bug-reports/mutations";
import { reportName } from "@/lib/bug-reports/words";
import { failureSaid } from "@/lib/load-failure";
import { queryClient } from "@/query-client";

/** The most either text field takes, as the server does. */
export const MAX_TEXT = 4000;

/**
 * Report a bug: what went wrong, what the person expected, and a screenshot or a file if they have
 * one. Nothing else to fill in. OpenBot adds its version and the app's recent failed requests itself
 * (lib/bug-reports/mutations.ts), and the server adds the rest; the person never sees a log.
 *
 * Its own screen, reached from Help in the account menu with the page the person was on (`from`), so
 * the report can say where it happened.
 */
export function ReportBugPage({ from }: { from?: string }) {
  const create = useMutation(createBugReportMutationOptions(queryClient));
  const sent = create.data;
  return (
    <PageShell
      description="Tell the OpenBot team what went wrong, and they'll look into it."
      title="Report a bug"
    >
      {sent ? (
        <PageEmpty
          action={
            <Button
              render={(props) => (
                <Link
                  {...props}
                  params={{ reportId: sent.id }}
                  to="/bug-reports/$reportId"
                />
              )}
              size="sm"
              variant="outline"
            >
              See the report
            </Button>
          }
          icon={IconCircleCheck}
          title={`${reportName(sent.number)} is saved`}
        >
          The OpenBot team will look at it. You can see where it stands in Your
          bug reports.
        </PageEmpty>
      ) : (
        <ReportForm
          from={from}
          onSend={(input) => create.mutate(input)}
          error={create.error}
          sending={create.isPending}
        />
      )}
      <PageSection>
        <PageRows>
          <Item render={<Link to="/bug-reports" />} size="sm">
            <ItemContent>
              <ItemTitle>Your bug reports</ItemTitle>
              <ItemDescription>
                See the bugs you've reported and where each one stands.
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <IconChevronRight className="size-4 text-muted-foreground" />
            </ItemActions>
          </Item>
        </PageRows>
      </PageSection>
    </PageShell>
  );
}

function ReportForm({
  error,
  from,
  onSend,
  sending,
}: {
  error: Error | null;
  from: string | undefined;
  onSend: (input: {
    whatHappened: string;
    expected: string;
    pageUrl: string | undefined;
    attachments: File[];
  }) => void;
  sending: boolean;
}) {
  const ids = useId();
  const [whatHappened, setWhatHappened] = useState("");
  const [expected, setExpected] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [refused, setRefused] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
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
        onSend({ whatHappened, expected, pageUrl: from, attachments: files });
      }}
    >
      <PageCard
        footer={
          <Button disabled={sending} type="submit">
            {sending ? "Sending…" : "Send report"}
          </Button>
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
              onChange={(event) => setExpected(event.target.value)}
              placeholder="Optional"
              rows={3}
              value={expected}
            />
          </Field>
          <Field data-invalid={refused ? true : undefined}>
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
                      </ItemContent>
                      <ItemActions>
                        <Button
                          aria-label={`Remove ${file.name}`}
                          onClick={() => {
                            setFiles(files.filter((one) => one !== file));
                            setRefused(null);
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
