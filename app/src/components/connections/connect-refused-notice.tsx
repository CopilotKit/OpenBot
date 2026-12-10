import { IconAlertTriangle } from "@/components/icons";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { keyedLookup } from "@/lib/lookup";

/**
 * WHY A SIGN-IN ENDED WITHOUT AN ACCOUNT, as the server's callback names it: `?reason=` beside
 * `?connected=failed`, only where the app's own sign-in page said no and the sealed state named the
 * app (server/src/plugins/oauth.ts, `refusalOf`). `unfinished` is ours: a broker's sign-in that came
 * back failed (`?status=failed`), which says nothing more.
 *
 * A CODE, NEVER A SENTENCE: the words live here, so nothing on the address can put words in this
 * page's mouth. A Map, because the key comes off a URL and a plain object would answer `toString`.
 * A code this build does not know draws the plain failure.
 */
export type ConnectRefusal =
  | "declined"
  | "needs_admin"
  | "failed"
  | "unfinished";

const REFUSALS: ReadonlyMap<string, ConnectRefusal> = new Map([
  ["declined", "declined"],
  ["needs_admin", "needs_admin"],
  ["failed", "failed"],
]);

/** The reason off the address, or `failed` for one this build does not know. */
export function connectRefusalOf(reason: string | undefined): ConnectRefusal {
  return keyedLookup(REFUSALS, reason ?? "") ?? "failed";
}

/** What happened and what to do, in OpenBot's words, never the app's. */
export function connectRefusalWords(
  reason: ConnectRefusal,
  app: string,
): { title: string; description: string } {
  if (reason === "declined")
    return {
      title: `${app} isn't connected.`,
      description: `You didn't allow access on ${app}'s sign-in page. Connect again when you're ready.`,
    };
  if (reason === "needs_admin")
    return {
      title: `${app} needs your organization's approval.`,
      description: `Ask whoever manages your organization's ${app} accounts to approve OpenBot, then connect again.`,
    };
  if (reason === "unfinished")
    return {
      title: `${app} didn't connect.`,
      description: `Nothing was saved. If ${app} said your organization has to approve it, ask whoever manages your ${app} accounts first, then connect again.`,
    };
  return {
    title: `${app} didn't connect.`,
    description:
      "Nothing was saved. Connect again, or ask an admin if it keeps happening.",
  };
}

/**
 * A sign-in that ended without an account, said where the person is, with the one press that
 * starts it again. Connect again starts the sign-in from here: it never sends the person back to
 * find the app.
 */
export function ConnectRefusedNotice({
  app,
  appKey,
  reason,
  onConnect,
  pending = false,
  className,
}: {
  /** The app's name, as the page shows it. */
  app: string;
  appKey: string;
  reason: ConnectRefusal;
  onConnect: () => void;
  pending?: boolean;
  className?: string;
}) {
  const words = connectRefusalWords(reason, app);
  return (
    <Alert
      className={className}
      data-connect-refused={appKey}
      data-reason={reason}
      variant="warning"
    >
      <IconAlertTriangle />
      <AlertTitle>{words.title}</AlertTitle>
      {/* Stacked under the words, so a narrow window never squeezes the sentence beside it. */}
      <AlertDescription className="flex flex-col items-start gap-2">
        <span>{words.description}</span>
        <Button disabled={pending} onClick={onConnect} size="sm">
          Connect again
        </Button>
      </AlertDescription>
    </Alert>
  );
}
