import { createRoot } from "react-dom/client";
import { IconAlertTriangle } from "@/components/icons";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

/**
 * The destructive and warning alerts and the destructive button, on each surface the app puts them
 * on: the page, a card, a menu or dialog, and a muted row. A page of its own for
 * status-fill-paint.test.tsx to bundle and load in a browser; the test sets light or dark on the
 * page's root, as the app's theme does.
 */
const SURFACES = [
  ["page", "bg-background"],
  ["card", "bg-card"],
  ["popover", "bg-popover"],
  ["muted", "bg-muted"],
] as const;

function OnSurface({ id, surface }: { id: string; surface: string }) {
  return (
    <div className={`grid gap-3 rounded-lg p-3 ${surface}`} data-ground={id}>
      {(["destructive", "warning"] as const).map((tone) => (
        <Alert data-probe={`alert ${tone}`} key={tone} variant={tone}>
          <IconAlertTriangle aria-hidden />
          <AlertTitle>Replaces history: 3 commits leave main</AlertTitle>
          <AlertDescription>
            Saving overwrites the branch with the Bot's commits.
          </AlertDescription>
        </Alert>
      ))}
      <div>
        <Button data-probe="button destructive" variant="destructive">
          Delete conversation
        </Button>
      </div>
    </div>
  );
}

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <main className="min-h-svh bg-background p-6 text-foreground">
      <div className="mx-auto grid max-w-xl gap-3">
        {SURFACES.map(([id, surface]) => (
          <OnSurface id={id} key={id} surface={surface} />
        ))}
      </div>
    </main>,
  );
