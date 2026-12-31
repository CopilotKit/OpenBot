import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { PageCard, PageShell } from "@/components/layout/page-shell";
import {
  ReviewChanges,
  readOnlySentences,
} from "@/components/manage/tool-permission-review";
import { Button, buttonVariants } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { idempotencyKey } from "@/lib/api/request";
import { appsQueryOptions } from "@/lib/apps/queries";
import { ClientError } from "@/lib/client";
import { loadFailure } from "@/lib/load-failure";
import { useManagePaths } from "@/lib/manage-paths";
import { cn } from "@/lib/utils";
import { applyOrganizationToolPermissionsMutationOptions } from "@/lib/tool-permissions/mutations";
import {
  isCatalogUnavailable,
  isReviewOutdated,
  organizationToolPermissionsReviewQueryOptions,
  type ToolPermissionSave,
} from "@/lib/tool-permissions/queries";
import { queryClient } from "@/query-client";

/** What the person reads once the save is done, wherever they are by then. */
export function readOnlyReceipt(saved: ToolPermissionSave): string {
  const { review } = saved;
  const name = review.appName;
  if (review.readOnly?.after === false)
    return `Read-only is off for ${name}. Its actions follow their own settings again.`;
  const blocked = review.totals.willChange;
  return blocked === 0
    ? `${name} is read-only for everyone's Bots.`
    : `${name} is read-only for everyone's Bots. ${blocked.toLocaleString()} more ${blocked === 1 ? "action" : "actions"} blocked.`;
}

/**
 * Making a connector read-only for everyone's Bots, or turning that off: what it would change, then
 * one save of exactly what was shown.
 *
 * The review comes from the server (reviewOrganizationToolPermissions), worked out from the
 * connector's whole catalog and what is set now, and writes nothing. Back leaves without saving.
 * The save sends the review's token: when anything changed since, the server saves nothing and
 * refuses with REVIEW_OUTDATED, and the review here is read again for the person to look at before
 * they press again. A catalog the server couldn't read is said as that, with Retry, never as a
 * connector with no actions.
 */
export function ReadOnlyReviewPage({ pluginKey: key }: { pluginKey: string }) {
  const navigate = useNavigate();
  const paths = useManagePaths();
  const apps = useQuery(appsQueryOptions());
  const app = apps.data?.find((row) => row.id === key);
  const title = app?.title ?? key;
  const back = { label: title, linkProps: paths.plugin(key) };

  /*
   * Which way this visit asks, fixed once the connector is read: the save writes the new state into
   * the connectors' cache before the page leaves, and the question must not turn round under the
   * person's press.
   */
  const [turnOn, setTurnOn] = useState<boolean | undefined>(undefined);
  useEffect(() => {
    if (turnOn === undefined && app)
      setTurnOn(app.organizationReadOnly !== true);
  }, [app, turnOn]);

  const proposal = { readOnly: turnOn ?? true };
  const review = useQuery({
    ...organizationToolPermissionsReviewQueryOptions(key, proposal),
    enabled: turnOn !== undefined,
  });
  const apply = useMutation(
    applyOrganizationToolPermissionsMutationOptions(queryClient),
  );
  /*
   * One key per press, kept for the review it saved: pressing again after an answer that never came
   * back asks the same question, and the server answers what it answered the first time. A refusal
   * the server did answer starts a new key.
   */
  const pressKey = useRef<{ token: string; key: string } | null>(null);

  const question = turnOn
    ? `Make ${title} read-only?`
    : `Turn off read-only for ${title}?`;
  const scope = `Everyone's Bots · All ${title} connector accounts`;

  if (apps.isPending)
    return (
      <PageShell backButton={back} title={question}>
        {null}
      </PageShell>
    );
  if (!apps.data)
    return (
      <PageShell backButton={back} title={question}>
        <p className="text-destructive text-sm" role="alert">
          {loadFailure(
            apps.error,
            "Couldn't load connectors. Try again in a moment.",
          )}
        </p>
      </PageShell>
    );
  if (!app)
    return (
      <PageShell backButton={back} title={title}>
        <p className="text-muted-foreground text-sm">
          This connector isn't set up in your organization.
        </p>
      </PageShell>
    );

  const press = () => {
    const data = review.data;
    if (!data || turnOn === undefined) return;
    if (pressKey.current?.token !== data.reviewToken)
      pressKey.current = { token: data.reviewToken, key: idempotencyKey() };
    apply.mutate(
      {
        appId: key,
        proposal: { readOnly: turnOn },
        reviewToken: data.reviewToken,
        idempotencyKey: pressKey.current.key,
      },
      {
        onSuccess: (saved) => {
          toast.add({ title: readOnlyReceipt(saved), type: "success" });
          void navigate(paths.plugin(key));
        },
        onError: (error) => {
          if (error instanceof ClientError && error.status > 0)
            pressKey.current = null;
        },
      },
    );
  };

  const data = review.data;
  const already =
    data?.readOnly !== undefined &&
    data?.readOnly !== null &&
    data.readOnly.before === data.readOnly.after;
  const outdated = isReviewOutdated(apply.error);

  return (
    <PageShell backButton={back} description={scope} title={question}>
      {review.isPending ? null : review.error && !data ? (
        <div className="flex flex-wrap items-center gap-3" role="alert">
          <p className="text-destructive text-sm">
            {loadFailure(
              review.error,
              isCatalogUnavailable(review.error)
                ? `Couldn't load ${title}'s actions. Nothing was changed. Try again in a moment.`
                : "Couldn't work out what this would change. Try again.",
            )}
          </p>
          <Button
            disabled={review.isFetching}
            onClick={() => void review.refetch()}
            size="sm"
            type="button"
            variant="outline"
          >
            Retry
          </Button>
        </div>
      ) : data ? (
        <PageCard
          footer={
            <>
              {/* Back goes to the connector's page without saving: a link that looks like a button. */}
              <Link
                {...paths.plugin(key)}
                className={cn(
                  buttonVariants({ size: "lg", variant: "outline" }),
                )}
              >
                Back
              </Link>
              {already ? null : (
                <Button
                  disabled={apply.isPending || review.isFetching}
                  onClick={press}
                  size="lg"
                  type="button"
                >
                  {apply.isPending
                    ? "Saving…"
                    : turnOn
                      ? "Turn on read-only"
                      : "Turn off read-only"}
                </Button>
              )}
            </>
          }
        >
          {already ? (
            <p className="text-sm" role="status">
              {turnOn
                ? `${title} is already read-only for everyone's Bots.`
                : `${title} isn't read-only.`}
            </p>
          ) : (
            <>
              <div className="flex flex-col gap-2 text-sm" data-review-totals>
                {readOnlySentences(data, title).map((line) => (
                  <p key={line}>{line}</p>
                ))}
              </div>
              <ReviewChanges appId={key} review={data} />
            </>
          )}
          {apply.error ? (
            <div
              className="mt-4 flex flex-wrap items-center gap-3"
              data-refusal={outdated ? "outdated" : "failed"}
              role="alert"
            >
              <p className="text-destructive text-sm">
                {loadFailure(
                  apply.error,
                  outdated
                    ? "Something changed since this review. Nothing was saved. Look at it again before you save."
                    : "Couldn't save this. Nothing was changed. Try again.",
                )}
              </p>
            </div>
          ) : null}
        </PageCard>
      ) : null}
    </PageShell>
  );
}
