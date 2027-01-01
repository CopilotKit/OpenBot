import { type ReactNode, useLayoutEffect } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { markForPlaceholder } from "@/lib/deployment/redesign-root";
import { useDevicePreference } from "@/lib/sidebar-layout/device";

const ROWS = ["w-3/5", "w-4/5", "w-1/2", "w-2/3", "w-3/4"] as const;

/**
 * Reserve the same columns as the new frame without mounting a Bot, a live connection or
 * an interactive composer. Inbox has no subthread list. Phones have neither rail. */
export function RedesignPlaceholder({
  pathname,
  children,
}: {
  pathname: string;
  children: ReactNode;
}) {
  useLayoutEffect(() => markForPlaceholder(), []);
  const [names] = useDevicePreference("names-open", false, (value) =>
    typeof value === "boolean" ? value : undefined,
  );
  const inbox = pathname === "/inbox" || pathname.startsWith("/inbox/");
  const home = pathname === "/";
  const chat = /^\/(channel|group|new-subthread)(\/|$)/.test(pathname);
  return (
    <div
      className="redesign-shell"
      data-names-open={names ? "" : undefined}
      data-frame-placeholder=""
    >
      <span className="sr-only" role="status">
        Loading OpenBot
      </span>
      <div
        aria-hidden="true"
        className="flex shrink-0 overflow-hidden phone:hidden"
      >
        <div className="bot-rail items-center gap-4 py-4">
          {ROWS.map((width) => (
            <div key={width} className="flex h-8 shrink-0 items-center gap-3">
              <Skeleton className="size-7 rounded-full" />
              {names ? <Skeleton className="h-3 w-32" /> : null}
            </div>
          ))}
          <Skeleton className="mt-auto size-7 shrink-0 rounded-full" />
        </div>
        {inbox ? null : (
          <div className="flex w-(--shell-list) flex-col gap-6 bg-(--rail) px-5 py-4">
            <Skeleton className="h-7 w-2/3" />
            {ROWS.map((width) => (
              <Skeleton className={`h-3 ${width}`} key={width} />
            ))}
          </div>
        )}
      </div>
      <div className="shell-main">
        {children}
        <div aria-busy="true" className="flex min-h-0 flex-1 flex-col">
          {home || chat ? (
            <div
              aria-hidden="true"
              className={`mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col items-center gap-8 p-4 ${home ? "justify-center" : "justify-end"}`}
            >
              {home ? (
                <Skeleton className="h-12 w-48 rounded-full phone:h-10" />
              ) : null}
              <Skeleton
                className={
                  home
                    ? "h-27 w-full rounded-composer-home phone:rounded-composer-home-phone"
                    : "h-14 w-full rounded-composer phone:h-26 phone:rounded-composer-phone"
                }
              />
            </div>
          ) : (
            <div
              aria-hidden="true"
              className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-6 pt-16"
            >
              <Skeleton className="h-6 w-1/4" />
              <Skeleton className="h-3 w-3/5" />
              <Skeleton className="h-3 w-2/5" />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
