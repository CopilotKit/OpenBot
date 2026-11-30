import type { ArtifactExportFormat } from "@openbot/shared/artifacts/export-formats";
import { IconDownload, IconLoader2 } from "@tabler/icons-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { toast } from "@/components/ui/toast";
import { makeArtifactFile, saveReadyExport } from "@/lib/artifacts/exports";
import { exportFormats } from "@/lib/artifacts/words";
import { failureSaid } from "@/lib/load-failure";

/**
 * Download the version on screen as a real file: the formats its kind can be made into (a deck as
 * PowerPoint, PDF or pictures; a sheet as Excel or CSV). Choosing one asks the server to make it,
 * says so while it is being made, and hands it to the browser to save when it is ready. A version
 * never changes, so a file made once is ready at once the next time.
 */
export function DownloadMenu({
  artifactId,
  kind,
  version,
}: {
  artifactId: string;
  kind: string;
  version: number;
}) {
  const formats = exportFormats(kind);
  const [making, setMaking] = useState<ArtifactExportFormat | null>(null);
  if (formats.length === 0) return null;

  const make = async (format: ArtifactExportFormat, label: string) => {
    setMaking(format);
    try {
      saveReadyExport(await makeArtifactFile({ artifactId, version, format }));
    } catch (error) {
      toast.add({
        title: `Couldn't make the ${label} file`,
        description: failureSaid(error as Error),
        type: "error",
      });
    } finally {
      setMaking(null);
    }
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            aria-label={making ? "Making the file" : "Download"}
            size="icon-sm"
            variant="ghost"
          />
        }
      >
        {making ? (
          <IconLoader2 className="animate-spin motion-reduce:animate-none" />
        ) : (
          <IconDownload />
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Download v{version} as</DropdownMenuLabel>
          {formats.map((one) => (
            <DropdownMenuItem
              disabled={making !== null}
              key={one.format}
              onClick={() => void make(one.format, one.label)}
            >
              <span className="flex-1">{one.label}</span>
              {making === one.format ? (
                <span className="text-muted-foreground text-xs">Making…</span>
              ) : null}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
