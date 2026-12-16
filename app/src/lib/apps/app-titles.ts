import type { AppTitleOf } from "@openbot/shared/tool-name";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { appsQueryOptions } from "./queries";

/**
 * App keys to the names the apps were given, for the lines that name an app an approval acts on:
 * an approval card, the waiting line, a conversation's allowances and the approval rules
 * (`AppTitleOf` in shared/tool-name.ts says why). Read from the apps list the Apps page reads, so an
 * app is named as it is there. Until the list arrives, or for an app not on it, the lookup knows
 * nothing and the app is named from its key, as before.
 */
export function useAppTitleOf(): AppTitleOf {
  const apps = useQuery({ ...appsQueryOptions(), staleTime: 60_000 });
  const titles = useMemo(
    () => new Map((apps.data ?? []).map((app) => [app.id, app.title])),
    [apps.data],
  );
  return useCallback((key: string) => titles.get(key), [titles]);
}
