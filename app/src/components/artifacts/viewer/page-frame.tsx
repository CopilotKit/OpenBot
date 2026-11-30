/**
 * A page artifact, running in its sandbox.
 *
 * STAND-IN FOR THE SANDBOX'S OWN FRAME. The page is served from the artifacts host at
 * `<link>/content`, always with `Content-Security-Policy: sandbox allow-scripts`, and framed here
 * with `sandbox="allow-scripts"` and never `allow-same-origin`, so it runs with an opaque origin and
 * reaches nothing of OpenBot's. The sandbox's frame and its bridge (ready, resize, theme, open-link,
 * errors and "Try fixing") take this one's place when they land; the attributes stay the same.
 */
export function PageFrame({
  link,
  version,
  title,
}: {
  /** The artifact's own address on the artifacts host. */
  link: string;
  version: number;
  title: string;
}) {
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
