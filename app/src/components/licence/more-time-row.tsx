import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { didToday, markToday } from "@/lib/licence/today";
import { AskForMoreTimeDialog } from "./ask-for-more-time";

/** The last of the License page's rows: asking OpenBot by CopilotKit for more time. */
export function MoreTimeRow({
  action,
  now,
  personId,
}: {
  /** The button's words. */
  action: string;
  now: number;
  personId: string;
}) {
  const [asking, setAsking] = useState(false);
  return (
    <div>
      <Separator />
      <Item size="sm">
        <ItemContent>
          <ItemTitle>Need longer?</ItemTitle>
          <ItemDescription className="line-clamp-none">
            {didToday("asked", personId, now) ? (
              <span role="status">
                You asked today. OpenBot by CopilotKit will answer you by email.
              </span>
            ) : (
              "Ask OpenBot by CopilotKit, which answers you by email."
            )}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          <Button onClick={() => setAsking(true)} size="sm" variant="outline">
            {action}
          </Button>
        </ItemActions>
      </Item>
      <AskForMoreTimeDialog
        onOpenChange={setAsking}
        onSent={() => markToday("asked", personId, Date.now())}
        open={asking}
      />
    </div>
  );
}
