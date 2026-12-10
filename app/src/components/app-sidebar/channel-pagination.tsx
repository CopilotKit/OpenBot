import type { UseInfiniteQueryResult } from "@tanstack/react-query";
import { type RefObject, useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { loadFailure } from "@/lib/load-failure";

type Props = {
  query: Pick<
    UseInfiniteQueryResult<unknown>,
    | "hasNextPage"
    | "isFetching"
    | "isFetchingNextPage"
    | "isFetchNextPageError"
    | "fetchNextPage"
    | "error"
  >;
  scrollRoot: RefObject<HTMLDivElement | null>;
  searching: boolean;
};

export function ChannelPagination({ query, scrollRoot, searching }: Props) {
  const sentinel = useRef<HTMLDivElement>(null);
  const {
    hasNextPage,
    isFetching,
    isFetchingNextPage,
    isFetchNextPageError,
    fetchNextPage,
    error,
  } = query;

  useEffect(() => {
    // Filtering can expose the sentinel immediately. Let people explicitly
    // expand their search instead of downloading their entire history.
    if (
      searching ||
      !hasNextPage ||
      isFetching ||
      isFetchNextPageError ||
      !scrollRoot.current ||
      !sentinel.current ||
      typeof IntersectionObserver === "undefined"
    ) {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          void fetchNextPage({ cancelRefetch: false });
        }
      },
      { root: scrollRoot.current, rootMargin: "160px 0px" },
    );
    observer.observe(sentinel.current);
    return () => observer.disconnect();
  }, [
    fetchNextPage,
    hasNextPage,
    isFetchNextPageError,
    isFetching,
    scrollRoot,
    searching,
  ]);

  if (!hasNextPage) return null;

  return (
    <div ref={sentinel} className="px-2 py-3 text-center">
      {isFetchNextPageError ? (
        <p role="alert" className="mb-2 text-xs text-muted-foreground">
          {loadFailure(error, "Couldn't load older conversations.")}
        </p>
      ) : null}
      <Button
        variant="ghost"
        size="sm"
        // 44px and a size up on a phone or in a narrow window, as the rows above it are.
        className="w-full text-xs pointer-coarse:h-11 max-md:h-11 pointer-coarse:text-sm max-md:text-sm"
        disabled={isFetching}
        onClick={() => void fetchNextPage({ cancelRefetch: false })}
      >
        {isFetchingNextPage
          ? "Loading older conversations…"
          : isFetchNextPageError
            ? "Try again"
            : "Load older conversations"}
      </Button>
    </div>
  );
}
