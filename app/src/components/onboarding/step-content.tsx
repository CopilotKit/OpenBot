import { motion, useReducedMotionConfig } from "motion/react";
import type { ReactNode, Ref } from "react";
import { IconArrowRight, IconChevronRight } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  FirstVisitActions,
  FirstVisitBack,
  useInFirstVisit,
} from "./first-visit";
import { SETTLE_EASE } from "./stage";

/** Play the step's entrance without making a form wait for a timer. */
export function StepReveal({
  children,
  delay = 0,
  className,
}: {
  children: ReactNode;
  delay?: number;
  className?: string;
}) {
  const reduced = useReducedMotionConfig();
  return (
    <motion.div
      animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
      className={className}
      initial={reduced ? false : { opacity: 0, y: 8, filter: "blur(4px)" }}
      transition={{
        delay: reduced ? 0 : delay,
        duration: reduced ? 0 : 0.45,
        ease: SETTLE_EASE,
      }}
    >
      {children}
    </motion.div>
  );
}

/**
 * The step's heading. In the new design's frame it is the design's: the heading on its own line and
 * the lead under it as a paragraph; before it, one sentence with the lead after the title.
 */
export function StepHeading({
  title,
  lead,
  large = false,
  headingRef,
}: {
  title: string;
  lead?: string;
  large?: boolean;
  headingRef?: Ref<HTMLHeadingElement>;
}) {
  const framed = useInFirstVisit();
  if (framed)
    return (
      <StepReveal className="fv-heading">
        <h1 id="first-visit-heading" ref={headingRef} tabIndex={-1}>
          {title}
        </h1>
        {lead ? <p>{lead}</p> : null}
      </StepReveal>
    );
  return (
    <StepReveal
      className={cn(
        "text-pretty font-medium leading-tight tracking-tight",
        large ? "text-3xl sm:text-4xl" : "text-2xl",
      )}
    >
      <h1 className="inline font-medium" ref={headingRef} tabIndex={-1}>
        {title}
        {lead && !/[.?!]$/.test(title) && <span aria-hidden>.</span>}
      </h1>
      {lead && (
        <>
          {" "}
          <p className="inline text-muted-foreground">{lead}</p>
        </>
      )}
    </StepReveal>
  );
}

/** The step's buttons: under it, or in the new design's frame, in its footer. */
export function StepActions({ children }: { children: ReactNode }) {
  const framed = useInFirstVisit();
  if (framed) return <FirstVisitActions>{children}</FirstVisitActions>;
  return (
    <StepReveal className="flex flex-wrap items-center gap-2" delay={0.24}>
      {children}
    </StepReveal>
  );
}

/** The step's way on. In the new design's frame, its footer's main button, with the design's arrow. */
export function StepContinue({
  children,
  ...props
}: React.ComponentProps<typeof Button>) {
  const framed = useInFirstVisit();
  return (
    <Button {...props} data-first-next="">
      {children}
      {framed ? (
        <IconChevronRight aria-hidden data-icon="inline-end" />
      ) : (
        <IconArrowRight aria-hidden data-icon="inline-end" />
      )}
    </Button>
  );
}

/**
 * Back to the step before (or to where the step itself began). A quiet button beside the others, or
 * in the new design's frame, the arrow at the left of its header.
 */
export function StepBack({
  onClick,
  disabled,
}: {
  onClick: () => void;
  disabled?: boolean;
}) {
  const framed = useInFirstVisit();
  if (framed) return <FirstVisitBack disabled={disabled} onClick={onClick} />;
  return (
    <Button disabled={disabled} onClick={onClick} type="button" variant="ghost">
      Back
    </Button>
  );
}
