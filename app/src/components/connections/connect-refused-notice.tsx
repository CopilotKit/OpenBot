import { IconAlertTriangle } from "@/components/icons";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

/**
 * A sign-in that came back without an account, said where the person is, with the one press that
 * starts it again where that can help.
 *
 * The words are never this component's: they come from the closed set of codes the server sent
 * back (`connectFailureNotice` in lib/connections/connect-failure.ts) or from the page's own
 * sentence for a directory's `?status=failed` (`BROKER_SIGN_IN_FAILED`), so nothing on the address
 * can put words in the page's mouth. Connect again starts the sign-in from here; it never sends the
 * person back to find the app. Without `onConnect` (a step only an admin or the app's owner can
 * fix, or an app this page doesn't hold) there is nothing to press.
 */
export function ConnectRefusedNotice({
  text,
  reference = null,
  appKey,
  onConnect,
  pending = false,
  className,
}: {
  /** What failed and what to do. */
  text: string;
  /** For whoever looks into it: the server's reference, and the app's own code where it sent one. */
  reference?: string | null;
  /** The app's key, where the page knows which app it was. */
  appKey?: string | undefined;
  onConnect?: (() => void) | undefined;
  pending?: boolean;
  className?: string;
}) {
  return (
    <Alert
      className={className}
      data-connect-refused={appKey ?? ""}
      variant="warning"
    >
      <IconAlertTriangle />
      {/* Stacked under the words, so a narrow window never squeezes the sentence beside it. */}
      <AlertDescription className="flex flex-col items-start gap-2">
        <span>{text}</span>
        {reference ? (
          <span className="text-muted-foreground text-xs tabular-nums">
            {reference}
          </span>
        ) : null}
        {onConnect ? (
          <Button disabled={pending} onClick={onConnect} size="sm">
            Connect again
          </Button>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}
