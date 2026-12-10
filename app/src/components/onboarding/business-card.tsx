import {
  motion,
  useMotionValue,
  useReducedMotionConfig,
  useSpring,
} from "motion/react";
import type { PointerEvent } from "react";
import { Card } from "@/components/ui/card";

/** How far the card leans toward the pointer, in degrees. */
const TILT = 8;

/**
 * The person on a business card: a letter tile for their organization (or them), their name, their
 * organization and their email. It shows what is typed as it is typed, and leans a little toward
 * the pointer. With "reduce motion" it stays still. Long names are cut short inside the card.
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
  const letter = (organization || name || email).trim().charAt(0).toUpperCase();
  return (
    <div
      className="[perspective:900px]"
      onPointerLeave={rest}
      onPointerMove={lean}
    >
      <motion.div style={reduce ? undefined : { rotateX, rotateY }}>
        <Card
          className="aspect-[1.75] w-full justify-between gap-4 p-5 shadow-md sm:p-6"
          data-business-card=""
        >
          <div
            aria-hidden="true"
            className="flex size-11 items-center justify-center rounded-lg bg-primary text-lg font-semibold text-primary-foreground"
          >
            {letter}
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <p className="truncate text-xl font-semibold">{name || " "}</p>
            {organization !== undefined ? (
              <p className="truncate text-muted-foreground">
                {organization || " "}
              </p>
            ) : null}
            <p className="truncate text-sm text-muted-foreground">{email}</p>
          </div>
        </Card>
      </motion.div>
    </div>
  );
}
