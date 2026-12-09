import { Link } from "@tanstack/react-router";
import { IconInfoCircle } from "@/components/icons";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

/**
 * Who turned proactivity off, when it is off: the Chief of Staff doesn't run, and can't be set up,
 * until it is back on. An admin's choice is theirs to change, so it is only said; the person's own has
 * the way back beside it.
 */
export function ProactivityOffNotice({ off }: { off: string | null }) {
  if (off === null) return null;
  const byAdmin = off === "admin";
  return (
    <Alert className="mt-8" data-slot="proactivity-off" variant="warning">
      <IconInfoCircle />
      <AlertTitle>
        {byAdmin
          ? "Your admin turned off proactivity for you."
          : "You turned off proactivity."}
      </AlertTitle>
      <AlertDescription>
        {byAdmin
          ? "Your Chief of Staff can't run until they turn it back on."
          : "Turn it back on in Notifications for your Chief of Staff to run."}
      </AlertDescription>
      {byAdmin ? null : (
        <AlertAction>
          <Button
            render={(props) => <Link to="/settings/notifications" {...props} />}
            size="sm"
            variant="outline"
          >
            Notifications
          </Button>
        </AlertAction>
      )}
    </Alert>
  );
}
