import { IconCloudOff } from "@/components/icons";
import { useConnectionLost } from "@/lib/desktop/connection-lost";
import { bannerClassName } from "@/components/layout/banner";
import { cn } from "@/lib/utils";

/** What the line says while the browser says it is offline. */
export const OFFLINE_SAID = "You're offline. OpenBot will reconnect by itself.";

/**
 * What the line says while OpenBot at `host` doesn't answer: the network may be gone, or OpenBot
 * may be down, and from here the two look the same. OpenBot Desktop's launch screen says the same.
 */
export function unreachableSaid(host: string): string {
  return `You're offline, or ${host} isn't answering. OpenBot will reconnect by itself.`;
}

/**
 * One line saying OpenBot can't be reached, on every screen, until it answers again: the browser is
 * offline, or the OpenBot this page shows did not answer (`lib/desktop/connection-lost.ts`).
 *
 * In a browser, and inside OpenBot Desktop connected to an OpenBot that runs somewhere else, where
 * the page talks to the desktop app on this computer and it says when that OpenBot did not answer
 * (`lib/desktop/reachability.ts`). This line names the cause once; the screens under it wait for
 * OpenBot and say nothing of their own failures, and the person stays signed in. A local Desktop has
 * its own status, so it doesn't draw it.
 *
 * It clears on the next request that gets an answer. While it shows the screens' reads wait, and
 * OpenBot is asked now and then, backing off (`holdReadsWhileConnectionLost`); the screens fill in
 * by themselves once it answers.
 *
 * The same bar as the update banner, so it reads as OpenBot's own.
 */
export function ConnectionBanner() {
  const { lost: showing, address, offline } = useConnectionLost();

  if (!showing || address === null) return null;
  const said = offline ? OFFLINE_SAID : unreachableSaid(hostOf(address));
  return (
    <aside
      aria-label="Connection"
      className={cn("flex flex-col justify-center", bannerClassName)}
    >
      <div className="flex min-h-7 min-w-0 items-center gap-x-2">
        <IconCloudOff
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground"
        />
        <p
          className="min-w-0 text-pretty text-foreground [overflow-wrap:anywhere]"
          role="status"
          title={said}
        >
          {said}
        </p>
      </div>
    </aside>
  );
}

/** "openbot.example.com", with its port when it has one. */
function hostOf(address: string): string {
  try {
    return new URL(address).host || address;
  } catch {
    return address;
  }
}
