import { IconLock, IconSparkles } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { type FormEvent, type ReactNode, useId, useState } from "react";
import {
  ArtifactViewer,
  NOT_THERE,
  viewerFailure,
} from "@/components/artifacts/viewer/artifact-viewer";
import { OpenBotLogo } from "@/components/edition/openbot-logo";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { artifactQueryOptions } from "@/lib/artifacts/queries";
import { redeemArtifactInviteMutationOptions } from "@/lib/artifacts/sharing/mutations";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { ClientError } from "@/lib/client";
import { failureSaid } from "@/lib/load-failure";
import {
  setCurrentOrganization,
  useCurrentOrganizationId,
} from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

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
}: {
  artifactId: string;
  version: number | undefined;
  onVersionChange: (version: number | undefined) => void;
}) {
  const me = useQuery(currentUserQueryOptions());
  // The host names the artifact's organization only to somebody who may already see it; for anybody
  // else the artifact is not readable yet, and an invitation's code names it (CodeForm).
  const organization = useCurrentOrganizationId();
  const artifact = useQuery({
    ...artifactQueryOptions(artifactId),
    enabled: organization !== undefined,
  });
  if (me.isPending || (organization !== undefined && artifact.isPending))
    return null;
  const outside = !me.data;
  const unnamed = organization === undefined;
  const refused =
    unnamed ||
    (artifact.error instanceof ClientError &&
      (artifact.error.status === 404 ||
        artifact.error.status === 403 ||
        artifact.error.status === 401));
  return (
    <HostFrame artifactId={artifactId} outside={outside}>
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
            {outside && refused ? (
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

/**
 * Where somebody in the organization signs in on this host. The app's sign-in cookie never comes
 * here (it is the app's address alone), so this starts the server's hand-off: the app's address
 * vouches for whoever is signed in there, or has them sign in first, and sends them back here with
 * a session of this host's own (server: artifacts/sharing/host-sign-in.ts).
 */
export function artifactsHostSignInPath(artifactId: string): string {
  return `/api/auth/artifacts-host/start?${new URLSearchParams({ to: `/${artifactId}` })}`;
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

function HostFrame({
  artifactId,
  outside,
  children,
}: {
  artifactId: string;
  outside: boolean;
  children: ReactNode;
}) {
  return (
    <div className="flex h-svh min-h-0 flex-col bg-background text-foreground">
      <header className="flex h-12 shrink-0 items-center gap-2 border-border border-b px-4">
        <OpenBotLogo className="size-5" />
        <span className="font-semibold text-sm tracking-tight">OpenBot</span>
        {outside ? (
          <div className="ml-auto flex items-center gap-2">
            <span
              className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-muted-foreground text-xs"
              data-slot="made-by-a-bot"
            >
              <IconSparkles aria-hidden className="size-3.5" />
              Made by a Bot
            </span>
            <Button
              nativeButton={false}
              render={<a href={artifactsHostSignInPath(artifactId)} />}
              size="sm"
              variant="ghost"
            >
              Sign in
            </Button>
          </div>
        ) : null}
      </header>
      {outside ? (
        <p className="border-border border-b bg-muted px-4 py-2 text-muted-foreground text-xs">
          A Bot made this for someone who uses OpenBot. OpenBot hasn't checked
          what it says.
        </p>
      ) : null}
      <main className="flex min-h-0 flex-1 flex-col">{children}</main>
    </div>
  );
}
