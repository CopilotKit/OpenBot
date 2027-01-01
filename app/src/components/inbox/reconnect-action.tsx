import { useQuery } from "@tanstack/react-query";
import { AppAccessAction } from "@/components/plugins/app-access-action";
import type { TaskListEntry } from "@/lib/api/generated/model";
import { botAppQueryOptions } from "@/lib/app-access/queries";

/**
 * RECONNECT, ON A TASK STOPPED ON AN APP WHOSE ACCOUNT IS SIGNED OUT (`entry.reconnect`).
 *
 * The server says which app, from what it knew when the Bot's call met the signed-out account (the
 * task's wait kept that reason), never from the words of the failure. So only a task that truly waits
 * on a reconnect offers it; Try again stays for a task that couldn't finish for anything else.
 *
 * The button is the app's own (`AppAccessAction`): the same Reconnect a Bot's Apps row and the
 * conversation's card draw, opening the same sign-in in a new tab. Once the account is connected
 * again the server carries the task on by itself and Inbox hears it, so nothing here retries.
 */
export function ReconnectAction({ entry }: { entry: TaskListEntry }) {
  const app = entry.reconnect;
  const botId =
    entry.bots.find((bot) => bot.role === "holder")?.id ?? entry.bots[0]?.id;
  const access = useQuery({
    ...botAppQueryOptions(botId ?? "", app?.appId ?? ""),
    enabled: Boolean(app && botId),
  });
  if (!app || !botId) return null;
  // Connected again in the meantime: the task is carrying on, and there is nothing to press.
  if (access.data?.state === "ready") return null;
  return (
    <div className="inbox-reconnect" data-reconnect={app.appId}>
      <p className="inbox-answer-summary">
        Your {app.name} account is signed out. Reconnect it and this task
        carries on.
      </p>
      {access.data ? (
        <AppAccessAction access={access.data} agentId={botId} />
      ) : null}
    </div>
  );
}
