import { Link } from "@tanstack/react-router";
import { OpenBotOrb } from "@/components/agents/openbot-orb";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * A whole page a support session can't open (403 SUPPORT_SESSION_REFUSED): a conversation, a
 * credential, a trace. It says the server's own reason, in the frame `UnavailablePage` uses, never the
 * error screen with a stack trace or a blank page. Nothing is told to OpenBot: it is the rule working.
 */
export function SupportRefusedPage({ said }: { said: string }) {
  return (
    <div
      className="flex min-h-dvh w-full flex-1 flex-col items-center justify-center in-data-[slot=sidebar-inset]:min-h-0"
      data-support-refused=""
    >
      <div className="-mt-12 flex w-full max-w-82 flex-col items-center p-4">
        <OpenBotOrb size="56px" />
        <h1 className="mt-8 text-balance text-center font-medium text-2xl tracking-tight">
          Not open to support
        </h1>
        <p
          className="mt-3 text-pretty text-center text-muted-foreground text-sm"
          role="alert"
        >
          {said}
        </p>
        <Link
          className={cn(
            buttonVariants({ size: "lg", variant: "outline" }),
            "mt-8 h-10 w-full tracking-tight",
          )}
          to="/"
        >
          Go home
        </Link>
      </div>
    </div>
  );
}
