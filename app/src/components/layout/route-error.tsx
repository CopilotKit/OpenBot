import { useMutation, useQuery } from "@tanstack/react-query";
import { type ErrorComponentProps, Link } from "@tanstack/react-router";
import type * as React from "react";
import { useEffect, useRef, useState } from "react";
import { OpenBotOrb } from "@/components/agents/openbot-orb";
import { FrameState, NoAccessState } from "@/components/layout/frame-state";
import { useOptionalShell } from "@/components/redesign-shell/shell-state";
import { Button } from "@/components/ui/button";
import {
  isChunkLoadError,
  recoverChunk,
  thisBuild,
} from "@/lib/chunk-recovery";
import { useOffersBugReports } from "@/lib/deployment/queries";
import { openLogFolderMutationOptions } from "@/lib/desktop/mutations";
import { desktopStatusQueryOptions } from "@/lib/desktop/queries";
import { desktopShell } from "@/lib/desktop/shell";
import { errorDetails } from "@/lib/error-details";
import { refusedAccess } from "@/lib/no-access";
import { queryClient } from "@/query-client";

/**
 * OpenBot's screen for a route that failed, in place of the router's own "Something went wrong!"
 * box with the error's text in it.
 *
 * A part of the app that couldn't be fetched is fetched again first (`lib/chunk-recovery.ts`): once
 * the OpenBot answers, the page loads again by itself, once, and gets the build the OpenBot serves,
 * the new one when a release replaced this page's. Nothing is drawn meanwhile, so a page that
 * recovers never flashes an error.
 *
 * When that is spent, or the route failed some other way, the screen says what failed in plain
 * words and offers what helps: Reload, which loads the page again itself (OpenBot Desktop's window
 * has no reload button), a bug report with the details attached, Copy details, and in OpenBot Desktop its
 * log folder, as Settings offers them.
 *
 * Drawn where the route was: in the pane beside the sidebar, or the whole window when the route
 * was the whole window. The frame is the sign-in screen's, as the other whole-page answers are
 * (`NoOrganizationPage`, `UpdateScreen`). In the new design's frame it is the lane's error state
 * (`FrameState`): the frame stays, and the same presses and details are in the design's page.
 */
export function RouteError({
  error,
  onShown,
}: ErrorComponentProps & {
  /**
   * The screen is up: the person sees it. Not for a part that loads again by itself, which the
   * person never sees fail, so a report of an error screen is one somebody saw.
   */
  onShown?: () => void;
}) {
  const chunk = isChunkLoadError(error);
  const [stuck, setStuck] = useState(() => !chunk);
  const shown = useRef(onShown);
  shown.current = onShown;
  // A refusal drawn as the frame's denied state is no error screen: nothing is told of it.
  const denied = useOptionalShell() !== null && refusedAccess(error);

  useEffect(() => {
    if (stuck && !denied) shown.current?.();
  }, [stuck, denied]);

  useEffect(() => {
    if (stuck) return;
    let cancelled = false;
    void recoverChunk(() => !cancelled).then((next) => {
      // While the page loads again, nothing more is drawn.
      if (!cancelled && next === "stuck") setStuck(true);
    });
    return () => {
      cancelled = true;
    };
  }, [stuck]);

  if (!stuck)
    return (
      <div aria-busy="true" className="flex-1" role="status">
        <span className="sr-only">Loading</span>
      </div>
    );

  return <RouteErrorScreen chunk={chunk} error={error} />;
}

function RouteErrorScreen({
  chunk,
  error,
}: {
  chunk: boolean;
  error: unknown;
}) {
  // Inside the new design's frame, the failed page's lane says it; where the frame failed, the window.
  const inShell = useOptionalShell() !== null;
  const shell = desktopShell() !== null;
  // The app's own client, named: an error screen can be drawn above wherever it is provided.
  const status = useQuery(
    { ...desktopStatusQueryOptions({ memory: false }), enabled: shell },
    queryClient,
  );
  const logFolder = shell ? (status.data?.logFolder ?? null) : null;
  const reportable =
    useOffersBugReports(queryClient, { ask: false }) &&
    window.location.pathname !== "/report-a-bug";
  const openLogs = useMutation(openLogFolderMutationOptions(), queryClient);
  const [copied, setCopied] = useState<boolean | "failed">(false);
  const [at] = useState(() => new Date());

  const details = errorDetails(error, {
    path: window.location.pathname,
    build: thisBuild()?.split("/").pop() ?? null,
    desktop: status.data
      ? `OpenBot Desktop ${status.data.version} (${status.data.build})`
      : null,
    userAgent: navigator.userAgent,
    at,
  });

  const title = chunk ? "This page didn't load" : "This page couldn't be shown";
  const said = chunk
    ? "OpenBot couldn't download part of this page. Reload to try again."
    : "OpenBot ran into a problem showing this page. Reload to try again.";
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(details);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied("failed");
    }
  };

  /*
   * In the new design's frame the failed page's lane says it, in the design's page: the rails, the
   * list and the banners stay, with Back to where the person was, and the same presses and details.
   */
  /*
   * A page whose read the server refused this person, thrown to here from its loader or its
   * component, is the frame's denied state, not an error: nothing broke, and there is nothing to
   * report. Every page is covered, not only those that check their own reads.
   */
  if (inShell && refusedAccess(error)) return <NoAccessState thing="page" />;
  if (inShell)
    return (
      <FrameState said={said} state="error" title={title}>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => window.location.reload()}>Reload</Button>
          {reportable && (
            <Button
              render={<ReportLink chunk={chunk} details={details} />}
              variant="outline"
            >
              Report a bug
            </Button>
          )}
        </div>
        <section aria-label="Error details" data-slot="error-details">
          <h2 data-slot="page-section-title">Error details</h2>
          <pre>{details}</pre>
          <div className="flex flex-wrap gap-2">
            <Button onClick={copy} variant="outline">
              {copied === true ? "Copied" : "Copy details"}
            </Button>
            {logFolder ? (
              <Button
                disabled={openLogs.isPending}
                onClick={() => openLogs.mutate()}
                variant="outline"
              >
                Open log folder
              </Button>
            ) : null}
          </div>
          {copied === "failed" ? (
            <p className="text-destructive" role="alert">
              Couldn't copy the details. Select them above and copy them.
            </p>
          ) : null}
          {openLogs.error ? (
            <p className="text-destructive" role="alert">
              Couldn't open the log folder. Find it at {logFolder}.
            </p>
          ) : null}
        </section>
      </FrameState>
    );

  return (
    <div className="flex min-h-dvh w-full flex-1 flex-col items-center justify-center in-data-[slot=sidebar-inset]:min-h-0">
      <div className="-mt-12 flex w-full max-w-82 flex-col items-center p-4 text-center">
        <OpenBotOrb size="56px" />
        <h1 className="mt-8 text-balance font-medium text-2xl tracking-tight">
          {title}
        </h1>
        <p className="mt-3 text-balance text-muted-foreground text-sm">
          {said}
        </p>
        <div className="mt-8 flex w-full flex-wrap gap-2">
          <Button
            className="h-10 flex-1 tracking-tight"
            onClick={() => window.location.reload()}
            size="lg"
          >
            Reload
          </Button>
          {reportable && (
            <Button
              className="h-10 flex-1 tracking-tight"
              render={<ReportLink chunk={chunk} details={details} />}
              size="lg"
              variant="outline"
            >
              Report a bug
            </Button>
          )}
        </div>
        <h2 className="mt-8 text-muted-foreground text-sm">Error details</h2>
        <section aria-label="Error details" className="w-full">
          <pre className="mt-3 max-h-32 w-full overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-muted/50 px-3 py-2 text-left font-mono text-muted-foreground text-xs">
            {details}
          </pre>
        </section>
        <div className="mt-3 flex w-full flex-col gap-2">
          <Button
            className="h-10 w-full tracking-tight"
            onClick={copy}
            size="lg"
            variant="outline"
          >
            {copied === true ? "Copied" : "Copy details"}
          </Button>
          {copied === "failed" ? (
            <p className="text-balance text-destructive text-sm" role="alert">
              Couldn't copy the details. Select them above and copy them.
            </p>
          ) : null}
          {logFolder ? (
            <Button
              className="h-10 w-full tracking-tight"
              disabled={openLogs.isPending}
              onClick={() => openLogs.mutate()}
              size="lg"
              variant="outline"
            >
              Open log folder
            </Button>
          ) : null}
          {openLogs.error ? (
            <p className="text-balance text-destructive text-sm" role="alert">
              Couldn't open the log folder. Find it at {logFolder}.
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** Report a bug, with what failed and its details attached (the report page reads its state). */
function ReportLink({
  chunk,
  details,
  ...props
}: { chunk: boolean; details: string } & Omit<
  React.ComponentProps<"a">,
  "href"
>) {
  return (
    <Link
      {...props}
      search={{ from: window.location.pathname }}
      state={{
        reportError: {
          summary: chunk
            ? "This page didn't load."
            : "This page couldn't be shown.",
          details,
        },
      }}
      to="/report-a-bug"
    />
  );
}
