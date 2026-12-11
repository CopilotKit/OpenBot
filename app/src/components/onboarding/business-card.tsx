import {
  motion,
  useMotionValue,
  useReducedMotionConfig,
  useSpring,
} from "motion/react";
import type { PointerEvent } from "react";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

/** How far the card leans toward the pointer, in degrees. */
const TILT = 8;

/**
 * The person on a business card, as the prototype draws it: the organization's letter tile and name
 * along the top, the person's name large at the bottom and their email under it. It shows what is
 * typed as it is typed. While a name or the organization is still empty, the card says what goes
 * there in gray, and the tile waits outlined. It leans a little toward the pointer; with "reduce
 * motion" it stays still. Long names are cut short inside the card.
 *
 * The personal edition has no organization: the tile takes the person's letter, alone on top.
 *
 * It sits small in the middle of a backdrop as wide as the step, a muted fill with a hairline edge,
 * so a small card still fills the step.
 *
 * ONE EXCEPTION TO THE LEVELS (docs/design-system.md): a faint wash of `primary` toward one corner
 * and the `shadow-2xl` of something held over the page. It is a card in the hand, not a group of
 * fields, and this is the only place that draws one.
 */
export function BusinessCard({
  name,
  email,
  organization,
}: {
  name: string;
  email: string;
  organization?: string;
}) {
  const reduce = useReducedMotionConfig() ?? false;
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const rotateX = useSpring(y, { stiffness: 200, damping: 20 });
  const rotateY = useSpring(x, { stiffness: 200, damping: 20 });
  const lean = (event: PointerEvent<HTMLDivElement>) => {
    if (reduce) return;
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) return;
    x.set(((event.clientX - box.left) / box.width - 0.5) * 2 * TILT);
    y.set(-((event.clientY - box.top) / box.height - 0.5) * 2 * TILT);
  };
  const rest = () => {
    x.set(0);
    y.set(0);
  };
  const team = organization !== undefined;
  const typedName = name.trim();
  const typedOrganization = organization?.trim() ?? "";
  const letter = (team ? typedOrganization : typedName).charAt(0).toUpperCase();
  return (
    // The backdrop: as wide as the step, in a muted fill, with the card small in its middle. The
    // card leans toward the pointer anywhere over it.
    <div
      className="flex w-full justify-center rounded-xl border bg-muted px-6 py-10 [perspective:900px] sm:py-12"
      data-card-backdrop=""
      onPointerLeave={rest}
      onPointerMove={lean}
    >
      <motion.div
        className="w-full max-w-xs"
        style={reduce ? undefined : { rotateX, rotateY }}
      >
        <Card
          className="flex aspect-[1.75] w-full flex-col justify-between gap-3 rounded-xl bg-linear-to-br from-card from-40% to-primary/10 px-6 py-5 shadow-2xl"
          data-business-card=""
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <div
              aria-hidden="true"
              className={cn(
                "flex size-11 shrink-0 items-center justify-center rounded-md text-lg font-semibold transition-colors duration-300",
                letter
                  ? "bg-primary text-primary-foreground"
                  : "border border-dashed bg-muted text-muted-foreground",
              )}
              data-card-logo=""
              data-empty={letter ? undefined : ""}
            >
              {letter}
            </div>
            {team ? (
              <p className="truncate text-sm font-semibold">
                {typedOrganization || (
                  <Placeholder>Your organization</Placeholder>
                )}
              </p>
            ) : null}
          </div>
          <div className="flex min-w-0 flex-col">
            <p
              className="truncate text-2xl font-semibold tracking-tight"
              data-card-name=""
            >
              {typedName || <Placeholder>Your name</Placeholder>}
            </p>
            <p className="truncate text-sm text-muted-foreground">{email}</p>
          </div>
        </Card>
      </motion.div>
    </div>
  );
}

function Placeholder({ children }: { children: string }) {
  return <span className="font-normal text-muted-foreground">{children}</span>;
}
