import { motion, useReducedMotionConfig } from "motion/react";
import type { ReactNode, Ref } from "react";
import { IconArrowRight } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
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

export function StepActions({ children }: { children: ReactNode }) {
  return (
    <StepReveal className="flex flex-wrap items-center gap-2" delay={0.24}>
      {children}
    </StepReveal>
  );
}

export function StepContinue({
  children,
  ...props
}: React.ComponentProps<typeof Button>) {
  return (
    <Button {...props}>
      {children}
      <IconArrowRight aria-hidden data-icon="inline-end" />
    </Button>
  );
}
