import { useQuery } from "@tanstack/react-query";
import { type AppAccess, botAppsQueryOptions } from "@/lib/app-access/queries";
import { cn } from "@/lib/utils";

/** "Gmail", "Gmail and Google Calendar", "Gmail, Drive and Google Calendar". */
function names(titles: string[]): string {
  if (titles.length < 2) return titles.join("");
  return `${titles.slice(0, -1).join(", ")} and ${titles.at(-1)}`;
}

/**
 * What the Sharing page says about the apps this Bot uses on each person's own account (the
 * server's `teammatesUse`, "own"), or null where it holds none, or the server doesn't say. OpenBot
 * Mobile's Sharing screen says the same words (mobile/src/app-access.ts, held to these by its
 * tests).
 */
export function ownAccountsWords(
  apps: readonly Pick<AppAccess, "displayName" | "teammatesUse">[],
): string | null {
  const own = apps.filter((app) => app.teammatesUse === "own");
  if (own.length === 0) return null;
  const accounts = own.length === 1 ? "account" : "accounts";
  return `People who use this Bot use their own ${names(own.map((app) => app.displayName))} ${accounts}. It asks each of them first.`;
}

/**
 * Whose account people this Bot is shared with use, said on its Sharing page before it is shared
 * and while it is: their own, asked first, never its owner's. As the leaders do it: ChatGPT's GPTs,
 * Claude's connectors and Copilot Studio's agents sign each person in to their own account by
 * default, and ask at first use.
 */
export function OwnAccountsNotice({
  botId,
  className,
}: {
  botId: string;
  className?: string;
}) {
  const apps = useQuery(botAppsQueryOptions(botId)).data ?? [];
  const words = ownAccountsWords(apps);
  if (!words) return null;
  return (
    <p
      className={cn("text-muted-foreground text-sm", className)}
      data-slot="own-accounts"
      role="status"
    >
      {words}
    </p>
  );
}
