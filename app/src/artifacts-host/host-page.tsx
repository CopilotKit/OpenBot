import { IconSparkles } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { ArtifactViewer } from "@/components/artifacts/viewer/artifact-viewer";
import { OpenBotLogo } from "@/components/edition/openbot-logo";
import { currentUserQueryOptions } from "@/lib/auth/queries";

/**
 * An artifact at its own address on the artifacts host (`artifacts.open.bot/<id>`): what a share
 * link opens. The artifact only, never the conversation it was made in.
 *
 * Somebody signed in to the organization gets the whole viewer (versions, source, what changed,
 * Share). Anybody else (a public link, an invite's code) gets the version shared with them and a
 * Download, under a label saying a Bot made it, so nobody mistakes it for something OpenBot wrote.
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
  if (me.isPending) return null;
  const outside = !me.data;
  return (
    <HostFrame outside={outside}>
      <ArtifactViewer
        artifactId={artifactId}
        inApp={false}
        key={artifactId}
        onVersionChange={onVersionChange}
        outside={outside}
        place="page"
        version={version}
      />
    </HostFrame>
  );
}

function HostFrame({
  outside,
  children,
}: {
  outside: boolean;
  children: ReactNode;
}) {
  return (
    <div className="flex h-svh min-h-0 flex-col bg-background text-foreground">
      <header className="flex h-12 shrink-0 items-center gap-2 border-border border-b px-4">
        <OpenBotLogo className="size-5" />
        <span className="font-semibold text-sm tracking-tight">OpenBot</span>
        {outside ? (
          <span
            className="ml-auto inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-muted-foreground text-xs"
            data-slot="made-by-a-bot"
          >
            <IconSparkles aria-hidden className="size-3.5" />
            Made by a Bot
          </span>
        ) : null}
      </header>
      {outside ? (
        <p className="border-border border-b bg-muted px-4 py-2 text-muted-foreground text-xs">
          A Bot made this for someone using OpenBot. OpenBot hasn't checked what
          it says.
        </p>
      ) : null}
      <main className="flex min-h-0 flex-1 flex-col">{children}</main>
    </div>
  );
}
