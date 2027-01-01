import { lastingSessionStore } from "@openbot/shared/browser-storage";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useId,
  useState,
} from "react";
import {
  ArtifactViewer,
  NOT_THERE,
  viewerFailure,
} from "@/components/artifacts/viewer/artifact-viewer";
import { OpenBotLogo } from "@/components/edition/openbot-logo";
import { IconLock, IconSparkles } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { artifactQueryOptions } from "@/lib/artifacts/queries";
import { redeemArtifactInviteMutationOptions } from "@/lib/artifacts/sharing/mutations";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { ClientError } from "@/lib/client";
import { markRedesign } from "@/lib/deployment/redesign-root";
import { failureSaid } from "@/lib/load-failure";
import {
  setCurrentOrganization,
  useCurrentOrganizationId,
} from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import type { HostSignIn } from "./boot";

/**
 * An artifact at its own address on the artifacts host (`artifacts.open.bot/<id>`): what a share
 * link opens. The artifact only, never the conversation it was made in.
 *
 * Somebody signed in to the organization gets the whole viewer (versions, source, what changed,
 * Share). Anybody else (a public link, an invitation's code) gets the current version to read and
 * download, under a label saying a Bot made it, so nobody takes it for something OpenBot wrote. An
 * outside person the artifact isn't open to yet is offered the box for their invitation's code.
 */
export function ArtifactsHostPage({
  artifactId,
  version,
  onVersionChange,
  signIn = "hand-off",
}: {
  artifactId: string;
  version: number | undefined;
  onVersionChange: (version: number | undefined) => void;
  signIn?: HostSignIn;
}) {
  const me = useQuery(currentUserQueryOptions());
  // The host names the artifact's organization only to somebody who may already see it; for anybody
  // else the artifact is not readable yet, and an invitation's code names it (CodeForm).
  const organization = useCurrentOrganizationId();
  const artifact = useQuery({
    ...artifactQueryOptions(artifactId),
    enabled: organization !== undefined,
  });
  /*
   * Nobody signed in on this host, and the artifact refused to them on first sight: ask the app's
   * address, once, whether they are signed in there. Only then. A public link, or one their code
   * opened, is drawn at once with no trip away, and one that closes while it is open says so where
   * it is (the viewer's own notice), never by leaving the page.
   */
  const [leaving, setLeaving] = useState(false);
  const refusedOnSight =
    organization === undefined ||
    (!artifact.isPending &&
      artifact.dataUpdatedAt === 0 &&
      isRefusal(artifact.error));
  const silently =
    signIn === "hand-off" &&
    me.data === null &&
    refusedOnSight &&
    mayTrySilently(currentPath());
  useEffect(() => {
    if (!silently) return;
    const to = currentPath();
    noteTriedSilently(to);
    setLeaving(true);
    window.location.replace(artifactsHostSilentSignInPath(to));
  }, [silently]);
  if (
    silently ||
    leaving ||
    me.isPending ||
    (organization !== undefined && artifact.isPending)
  )
    return null;
  const outside = !me.data;
  // Nobody signs in to this OpenBot, and this browser isn't its own window: nothing here is readable.
  if (outside && signIn === "none")
    return (
      <HostFrame artifactId={artifactId} outside signIn={signIn}>
        <OpenInDesktop artifactId={artifactId} version={version} />
      </HostFrame>
    );
  const unnamed = organization === undefined;
  const refused = unnamed || isRefusal(artifact.error);
  return (
    <HostFrame artifactId={artifactId} outside={outside} signIn={signIn}>
      {unnamed || artifact.error ? (
        // A narrow column of its own: one sentence and, for somebody outside, one box.
        <div className="mx-auto w-full max-w-sm px-4 py-16">
          <Card className="flex flex-col gap-4 p-5">
            <div className="flex items-start gap-3">
              <span className="grid size-9 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
                <IconLock aria-hidden className="size-4" />
              </span>
              <p className="text-sm" role="alert">
                {artifact.error ? viewerFailure(artifact.error) : NOT_THERE}
              </p>
            </div>
            {outside && refused && signIn === "hand-off" ? (
              <>
                <SignInHere artifactId={artifactId} />
                <CodeForm artifactId={artifactId} />
              </>
            ) : null}
          </Card>
        </div>
      ) : (
        <ArtifactViewer
          artifactId={artifactId}
          inApp={false}
          key={artifactId}
          onVersionChange={onVersionChange}
          outside={outside}
          place="page"
          version={version}
        />
      )}
    </HostFrame>
  );
}

/** The server's answer that this person may not read the artifact (or that it isn't there). */
function isRefusal(error: unknown): boolean {
  return (
    error instanceof ClientError &&
    (error.status === 404 || error.status === 403 || error.status === 401)
  );
}

/**
 * Where somebody in the organization signs in on this host. The app's sign-in cookie never comes
 * here (it is the app's address alone), so this starts the server's hand-off: the app's address
 * vouches for whoever is signed in there, or has them sign in first, and sends them back here with
 * a session of this host's own (server: artifacts/sharing/host-sign-in.ts).
 */
export function artifactsHostSignInPath(artifactId: string): string {
  return `/api/auth/artifacts-host/start?${new URLSearchParams({ to: `/${artifactId}` })}`;
}

/**
 * THE SILENT CHECK. Somebody who opens their own artifact's link in a browser where they are signed
 * in to OpenBot should see it, not the sharing wall and a Sign in to press. So a page that finds
 * nobody signed in on this host asks the app's address once, by the same hand-off, with
 * `prompt=none`: signed in there, they come back signed in here; signed out, they come straight
 * back, and the page offers Sign in as before. OpenID Connect's `prompt=none` asks the same of a
 * sign-in server, and Microsoft's sign-in library checks for a session the same way, by a redirect
 * through the sign-in address when the browser keeps another site's cookies from it.
 *
 * Once a tab and address for {@link SILENT_RETRY_MS}, kept in the tab's session storage, so it never
 * goes round: a browser that keeps nothing there never tries.
 */
export function artifactsHostSilentSignInPath(to: string): string {
  return `/api/auth/artifacts-host/start?${new URLSearchParams({ to, prompt: "none" })}`;
}

const SILENT_KEY = "openbot-artifacts-host-silent:";
/** After this long a tab asks again: the person may have signed in to OpenBot since. */
const SILENT_RETRY_MS = 10 * 60_000;

function currentPath(): string {
  return `${window.location.pathname}${window.location.search}`;
}

/** Only where the note outlives the redirect: kept in memory it would be gone, and redirect forever. */
function mayTrySilently(path: string): boolean {
  try {
    const kept = lastingSessionStore();
    if (!kept) return false;
    const at = Number(kept.getItem(SILENT_KEY + path));
    return !(at > 0 && Date.now() - at < SILENT_RETRY_MS);
  } catch {
    return false;
  }
}

function noteTriedSilently(path: string): void {
  try {
    lastingSessionStore()?.setItem(SILENT_KEY + path, String(Date.now()));
  } catch {
    // Nothing kept, so nothing tried: mayTrySilently says no where storage throws.
  }
}

/**
 * The address that opens an artifact in OpenBot Desktop: its own `openbot://open` link, which a
 * notification's click uses too (desktop/src-tauri/src/notice.rs). Desktop brings its window forward
 * at the artifact's own page.
 */
export function openInDesktopAddress(
  artifactId: string,
  version: number | undefined,
): string {
  const path = `/artifacts/${encodeURIComponent(artifactId)}${
    version === undefined
      ? ""
      : `?${new URLSearchParams({ version: String(version) })}`
  }`;
  return `openbot://open?${new URLSearchParams({ path })}`;
}

/**
 * An OpenBot with nobody to sign in (OpenBot Desktop's) answers only its own window, so a browser
 * never shows its artifacts. Where the link was opened in one anyway, the page says where the
 * artifact is and opens it there.
 */
function OpenInDesktop({
  artifactId,
  version,
}: {
  artifactId: string;
  version: number | undefined;
}) {
  return (
    <div className="mx-auto w-full max-w-sm px-4 py-16">
      <Card className="flex flex-col gap-4 p-5">
        <div className="flex items-start gap-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
            <IconLock aria-hidden className="size-4" />
          </span>
          <p className="text-sm" role="alert">
            This artifact is in OpenBot on this computer. Open it in OpenBot to
            see it.
          </p>
        </div>
        <Button
          nativeButton={false}
          render={<a href={openInDesktopAddress(artifactId, version)} />}
        >
          Open in OpenBot
        </Button>
      </Card>
    </div>
  );
}

function SignInHere({ artifactId }: { artifactId: string }) {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-muted-foreground text-xs">
        In the organization it was shared with? Sign in to open it.
      </p>
      <Button
        nativeButton={false}
        render={<a href={artifactsHostSignInPath(artifactId)} />}
        variant="outline"
      >
        Sign in
      </Button>
    </div>
  );
}

/** The one-time code from an invitation email, which opens this artifact in this browser. */
function CodeForm({ artifactId }: { artifactId: string }) {
  const id = useId();
  const [code, setCode] = useState("");
  const redeem = useMutation(redeemArtifactInviteMutationOptions(queryClient));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (code.trim())
      redeem.mutate(
        { artifactId, code: code.trim() },
        // The answer names the artifact's organization, which the page reads it under from now on.
        {
          onSuccess: (opened) => setCurrentOrganization(opened.organizationId),
        },
      );
  };
  return (
    <form className="flex flex-col gap-2" onSubmit={submit}>
      <label className="font-medium text-sm" htmlFor={id}>
        Were you sent a code?
      </label>
      <p className="text-muted-foreground text-xs">
        Enter the code from your invitation email to open it.
      </p>
      <div className="flex items-center gap-2">
        <Input
          aria-invalid={redeem.isError || undefined}
          autoComplete="one-time-code"
          className="font-mono uppercase"
          id={id}
          onChange={(event) => setCode(event.target.value)}
          placeholder="Code"
          spellCheck={false}
          value={code}
        />
        <Button disabled={redeem.isPending || !code.trim()} type="submit">
          {redeem.isPending ? "Opening…" : "Open"}
        </Button>
      </div>
      {redeem.error ? (
        <p className="text-destructive text-xs" role="alert">
          {failureSaid(redeem.error)}
        </p>
      ) : null}
    </form>
  );
}

/**
 * The page around the artifact, in the new design: its tokens, corners and weights (app/src/redesign.css
 * applies under `data-redesign` on `<html>`). The host is a page of its own that most of its readers
 * open signed in to nothing, so no server's switch can answer for them: from OpenBot 1.5 it is the new
 * design's for everybody, as OpenBot Desktop's own windows are.
 */
function HostFrame({
  artifactId,
  outside,
  signIn,
  children,
}: {
  artifactId: string;
  outside: boolean;
  signIn: HostSignIn;
  children: ReactNode;
}) {
  useEffect(() => {
    markRedesign(true);
    return () => markRedesign(false);
  }, []);
  return (
    <div className="flex h-svh min-h-0 flex-col bg-background text-foreground">
      <header className="flex h-12 shrink-0 items-center gap-2 border-border border-b px-4">
        <OpenBotLogo className="size-5" />
        <span className="font-[615] text-sm tracking-tight">OpenBot</span>
        {outside ? (
          <div className="ml-auto flex items-center gap-2">
            <span
              className="inline-flex items-center gap-1 rounded-sm bg-card px-2 py-0.5 font-[495] text-muted-foreground text-xs"
              data-slot="made-by-a-bot"
            >
              <IconSparkles aria-hidden className="size-3.5" />
              Made by a Bot
            </span>
            {signIn === "hand-off" ? (
              <Button
                nativeButton={false}
                render={<a href={artifactsHostSignInPath(artifactId)} />}
                size="sm"
                variant="ghost"
              >
                Sign in
              </Button>
            ) : null}
          </div>
        ) : null}
      </header>
      {outside ? (
        <p className="border-border border-b bg-card px-4 py-2 text-muted-foreground text-xs">
          A Bot made this for someone who uses OpenBot. OpenBot hasn't checked
          what it says.
        </p>
      ) : null}
      <main className="flex min-h-0 flex-1 flex-col">{children}</main>
    </div>
  );
}
