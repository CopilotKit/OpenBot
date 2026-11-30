import { IconDownload } from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { organizationId } from "@/lib/api/request";
import { artifactExportAddress } from "@/lib/artifacts/api";
import { exportFormats } from "@/lib/artifacts/words";

/**
 * Download one version as a real file: the formats its kind can be made into (a deck as PowerPoint
 * or PDF, a sheet as Excel or CSV). Each is a plain link the browser downloads with the session,
 * made on the server from the version on screen.
 */
export function DownloadMenu({
  artifactId,
  kind,
  version,
  title,
  /** The address a format downloads from, when the viewer is not inside an organization (outside viewers). */
  addressOf,
}: {
  artifactId: string;
  kind: string;
  version: number;
  title: string;
  addressOf?: (format: string) => string;
}) {
  const formats = exportFormats(kind);
  const address = (format: string) =>
    addressOf
      ? addressOf(format)
      : artifactExportAddress(organizationId(), artifactId, version, format);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button aria-label="Download" size="icon-sm" variant="ghost" />}
      >
        <IconDownload />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Download v{version} as</DropdownMenuLabel>
          {formats.map((one) => (
            <DropdownMenuItem
              key={one.format}
              render={
                <a
                  download={`${title}${one.extension}`}
                  href={address(one.format)}
                />
              }
            >
              <span className="flex-1">{one.label}</span>
              <span className="text-muted-foreground text-xs">
                {one.extension}
              </span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
