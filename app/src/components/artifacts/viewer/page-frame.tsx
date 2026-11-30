import { useQuery } from "@tanstack/react-query";
import { organizationId } from "@/lib/api/request";
import { artifactSharingQueryOptions } from "@/lib/artifacts/sharing/queries";

/**
 * A page artifact, running in its sandbox.
 *
 * STAND-IN FOR THE SANDBOX'S OWN FRAME. The page is served from the artifacts host at
 * `<link>/content`, always with `Content-Security-Policy: sandbox allow-scripts`, and framed here
 * with `sandbox="allow-scripts"` and never `allow-same-origin`, so it runs with an opaque origin and
 * reaches nothing of OpenBot's. The sandbox's frame and its bridge (ready, resize, theme, open-link,
 * errors and "Try fixing") take this one's place when they land; the attributes stay the same.
 *
 * The artifact's link is its sharing's `url`. On the artifacts host itself, where the page is that
 * link, it is the page's own address.
 */
export function PageFrame({
  artifactId,
  version,
  title,
  link: given,
}: {
  artifactId: string;
  version: number;
  title: string;
  /** The artifact's own address, when the caller already has it. */
  link?: string;
}) {
  const sharing = useQuery({
    ...artifactSharingQueryOptions(organizationId(), artifactId),
    enabled: given === undefined,
  });
  const link = given ?? sharing.data?.url;
  if (!link) return null;
  const content = `${link.replace(/\/$/, "")}/content?version=${version}`;
  return (
    <iframe
      className="block h-full min-h-96 w-full flex-1 border-0 bg-background"
      data-slot="artifact-page-frame"
      referrerPolicy="no-referrer"
      sandbox="allow-scripts"
      src={content}
      title={title}
    />
  );
}
