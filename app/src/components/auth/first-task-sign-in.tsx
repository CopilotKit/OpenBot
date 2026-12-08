import { useState } from "react";
import AgentOrb from "@/components/agents/orb/agent-orb";
import { BrandName } from "@/components/edition/brand-name";
import { IconArrowRight, IconPlus } from "@/components/icons";
import { buttonVariants } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { hostedSignInAddress } from "@/lib/auth/hosted";
import { templateIcon } from "@/lib/bot-templates/library";
import { newId } from "@/lib/new-id";
import { authorizeStarterLaunch } from "@/lib/onboarding/starter-launch";
import {
  firstTaskPath,
  PRIMARY_FIRST_TASK,
  type SetupStarter,
  TEMPLATE_STARTERS,
} from "../../../../shared/first-task";
import { FirstTaskSample } from "./first-task-sample";

export function FirstTaskSignIn({ resumeUrl }: { resumeUrl: string }) {
  const [launches] = useState(() =>
    Object.fromEntries(
      [PRIMARY_FIRST_TASK, ...TEMPLATE_STARTERS].map(({ id }) => [id, newId()]),
    ),
  );

  function signInFor(task: SetupStarter) {
    return hostedSignInAddress(
      new URL(
        `${firstTaskPath(task)}&launch=${launches[task.id]}`,
        window.location.origin,
      ).href,
    );
  }

  return (
    <main className="grid min-h-svh bg-sidebar lg:grid-cols-[minmax(25rem,34rem)_minmax(0,1fr)]">
      <section className="flex flex-col gap-6 px-4 py-6 sm:px-10 lg:py-10">
        <div className="flex items-center gap-2.5 text-sm font-semibold">
          <AgentOrb size="24px" />
          <BrandName>OpenBot</BrandName>
        </div>

        <div className="my-auto">
          <h1 className="text-balance text-3xl font-semibold tracking-tight">
            What should your Bot do first?
          </h1>
          <p className="mt-3 max-w-prose text-pretty text-muted-foreground">
            Pick a starting point, then create a free account and connect your
            AI providers.
          </p>
          <Item
            variant="outline"
            size="sm"
            className="mt-6 flex-nowrap items-start gap-3 border-foreground bg-card sm:gap-4 [a,button]:hover:bg-accent"
            render={
              <a
                href={signInFor(PRIMARY_FIRST_TASK)}
                onClick={() =>
                  authorizeStarterLaunch(
                    PRIMARY_FIRST_TASK,
                    launches[PRIMARY_FIRST_TASK.id],
                  )
                }
              />
            }
          >
            <ItemMedia className="relative flex size-11 shrink-0 items-center justify-center rounded-lg border border-border bg-secondary sm:size-13">
              <AgentOrb size="28px" />
              <span className="absolute -right-1 -bottom-1 flex size-5 items-center justify-center rounded-full border border-border bg-background">
                <IconPlus className="size-3" aria-hidden />
              </span>
            </ItemMedia>
            <ItemContent className="min-w-0 gap-1">
              <ItemTitle className="text-base">
                {PRIMARY_FIRST_TASK.title}
              </ItemTitle>
              <ItemDescription className="line-clamp-none">
                Answer a few questions to set up a Bot for work you do again and
                again.
              </ItemDescription>
            </ItemContent>
            <ItemActions className="self-center">
              <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground sm:size-8">
                <IconArrowRight className="size-4" aria-hidden />
              </span>
            </ItemActions>
          </Item>
          <section aria-labelledby="first-task-templates" className="mt-5">
            <h2
              id="first-task-templates"
              className="text-sm font-medium text-muted-foreground"
            >
              Or create from a template
            </h2>
            <ul className="mt-2 flex flex-wrap gap-2">
              {TEMPLATE_STARTERS.map((task) => {
                const Icon = templateIcon(task.template.icon);
                return (
                  <li key={task.id}>
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <a
                            className={buttonVariants({
                              size: "sm",
                              variant: "outline",
                            })}
                            href={signInFor(task)}
                            onClick={() =>
                              authorizeStarterLaunch(task, launches[task.id])
                            }
                          />
                        }
                      >
                        <Icon aria-hidden />
                        {task.title}
                      </TooltipTrigger>
                      <TooltipContent role="tooltip">
                        {task.template.summary}
                      </TooltipContent>
                    </Tooltip>
                  </li>
                );
              })}
            </ul>
          </section>
        </div>

        <p className="text-sm text-muted-foreground">
          Already have an account?{" "}
          <a
            className="font-medium text-foreground underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring"
            href={hostedSignInAddress(resumeUrl)}
          >
            Sign in
          </a>
        </p>
      </section>
      <aside
        aria-label="Sample task result"
        className="relative isolate mx-2 mb-2 grid min-w-0 place-items-center overflow-hidden rounded-lg border border-border bg-secondary p-4 sm:p-8 lg:my-2 lg:ml-0"
      >
        <div aria-hidden className="empty-pattern" />
        <FirstTaskSample />
      </aside>
    </main>
  );
}
