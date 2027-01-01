import { Link } from "@tanstack/react-router";
import type { ComponentProps } from "react";
import { Button } from "@/components/ui/button";
import { openBotMaker } from "@/lib/bot-maker";
import { useRedesign } from "@/lib/deployment/queries";

/**
 * NEW BOT, FROM A SCREEN BOTH DESIGNS DRAW (an empty state, a routine box). The one opener every such
 * place uses, so none of them goes its own way:
 *
 * - in the new design it opens New Bot over the screen the person is on (`openBotMaker`), and only a
 *   Bot made goes anywhere, as the design has it. It is marked `data-new-bot`, so a New Bot that closes
 *   after its opener went away hands focus to it;
 * - without it, it is today's link to the Bots page with `?new`, unchanged.
 *
 * `app/tests/new-bot-entry-points.test.ts` fails on any other place that links to `/bots?new` and is
 * drawn in the new design.
 */
export function NewBotButton({
  onClick,
  ...props
}: Omit<ComponentProps<typeof Button>, "render" | "nativeButton">) {
  const redesign = useRedesign();
  if (redesign)
    return (
      <Button
        {...props}
        data-new-bot=""
        onClick={(event) => {
          onClick?.(event);
          openBotMaker({ opener: event.currentTarget });
        }}
        type="button"
      />
    );
  return (
    <Button
      {...props}
      onClick={onClick}
      render={(link) => <Link {...link} search={{ new: true }} to="/bots" />}
    />
  );
}
