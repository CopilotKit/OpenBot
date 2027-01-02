import { endedWithout, NOT_ANSWERED, NOT_RUN } from "@/lib/copilot/unanswered";
import { Badge, GalleryFrame } from "./frame";

/**
 * A card that waited on the person, closed without their answer, in the one way every such card says
 * it (`endedWithout`): turned away before it ran, with why, or left unanswered. `sent`: the person had
 * answered it on this card.
 */
export function EndedWithoutFrame({
  title,
  result,
  sent = false,
}: {
  title: string;
  result: unknown;
  sent?: boolean;
}) {
  const how = endedWithout(result, sent);
  return (
    <GalleryFrame
      action={
        <Badge tone="neutral">
          {how.ended === "not-run" ? NOT_RUN : NOT_ANSWERED}
        </Badge>
      }
      state={how.ended}
      title={title}
    >
      <p className="text-muted-foreground text-sm">
        {how.ended === "not-run" ? how.reason : how.line}
      </p>
    </GalleryFrame>
  );
}
