import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { IconChevronDown, IconPlus } from "@/components/icons";
import { PluginLogo } from "@/components/plugins/plugin-logo";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type {
  BotRoutineEventApp,
  BotRoutineEventType,
} from "@/lib/api/generated/model";
import { createBotRoutineTriggerMutationOptions } from "@/lib/bot-routines/mutations";
import { botRoutineEventsQueryOptions } from "@/lib/bot-routines/queries";
import { failureSaid } from "@/lib/load-failure";
import { queryClient } from "@/query-client";

/** What the picker says when the Bot has no app whose events can start a routine. */
const NO_APPS = "None of this Bot's connectors can start a routine yet.";

/**
 * More triggers, beside the description box: a routine an event in one of the Bot's connected apps
 * starts, chosen as Zapier and Make choose one (the app, then its event), from the apps this Bot can
 * use (`listBotRoutineEvents`). Picking an event makes the routine at once, paused and open, with its
 * note to test it and then turn it on; nothing runs until it is switched on.
 *
 * An app the person hasn't connected lists its events with the server's note in place of a choice:
 * a routine listens on its maker's own account, never anybody else's.
 */
export function RoutineEventPicker({
  botId,
  onMade,
}: {
  botId: string;
  onMade: (routineId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger
        data-routine-event-picker=""
        render={<Button type="button" variant="outline" />}
      >
        More triggers
        <IconChevronDown data-icon="inline-end" />
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label="More triggers"
        className="max-h-[min(36rem,var(--available-height))] w-[min(24rem,calc(100vw-2rem))] overflow-y-auto p-3"
      >
        {open ? (
          <EventCatalogue
            botId={botId}
            onMade={(routineId) => {
              setOpen(false);
              onMade(routineId);
            }}
          />
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

function EventCatalogue({
  botId,
  onMade,
}: {
  botId: string;
  onMade: (routineId: string) => void;
}) {
  const catalogue = useQuery(botRoutineEventsQueryOptions(botId));
  const make = useMutation(createBotRoutineTriggerMutationOptions(queryClient));
  const [chosen, setChosen] = useState<string | null>(null);
  const apps = catalogue.data?.apps ?? [];
  const shown = apps.find((app) => app.appId === chosen) ?? apps[0];
  const pick = (app: BotRoutineEventApp, event: BotRoutineEventType) => {
    if (make.isPending) return;
    make.reset();
    make.mutate(
      { botId, appId: app.appId, eventType: event.type },
      { onSuccess: (routine) => onMade(routine.item.id) },
    );
  };
  return (
    <section
      aria-labelledby={`${botId}-from-apps`}
      className="flex flex-col gap-3"
    >
      <h3
        className="font-medium text-muted-foreground text-xs"
        id={`${botId}-from-apps`}
      >
        From connected services
      </h3>
      {catalogue.isPending ? (
        <p className="text-muted-foreground text-sm" role="status">
          Loading this Bot's connectors…
        </p>
      ) : catalogue.error ? (
        <p className="text-destructive text-sm" role="alert">
          {failureSaid(catalogue.error)}
        </p>
      ) : !shown ? (
        <p className="text-muted-foreground text-sm" data-events-note="">
          {catalogue.data.note ?? NO_APPS}
        </p>
      ) : (
        <Tabs
          className="gap-3"
          onValueChange={(value) => setChosen(String(value))}
          value={shown.appId}
        >
          <TabsList
            aria-label="Connected services"
            className="h-auto w-full flex-wrap justify-start gap-1 group-data-horizontal/tabs:h-auto"
          >
            {apps.map((app) => (
              <TabsTrigger
                className="h-auto w-18 flex-none flex-col gap-1.5 px-1 py-2"
                data-app-id={app.appId}
                key={app.appId}
                value={app.appId}
              >
                <span className="flex size-9 items-center justify-center rounded-md border border-border bg-background">
                  <PluginLogo
                    appId={app.appId}
                    logo={app.logo}
                    name={app.title}
                  />
                </span>
                <span className="max-w-full truncate text-xs">{app.title}</span>
              </TabsTrigger>
            ))}
          </TabsList>
          {apps.map((app) => (
            <TabsContent
              className="flex flex-col gap-2"
              key={app.appId}
              value={app.appId}
            >
              {app.note ? (
                <p
                  className="text-muted-foreground text-sm"
                  data-events-note=""
                >
                  {app.note}
                </p>
              ) : null}
              {app.events.length > 0 ? (
                <div className="overflow-hidden rounded-md border border-border">
                  {app.events.map((event, index) => (
                    <div key={event.type}>
                      {index > 0 ? <Separator /> : null}
                      <Item
                        aria-label={`${app.title}: ${event.name}`}
                        className="rounded-none"
                        data-event-type={event.type}
                        onClick={() => pick(app, event)}
                        render={
                          <button
                            disabled={Boolean(app.note) || make.isPending}
                            type="button"
                          />
                        }
                        size="xs"
                      >
                        <ItemContent>
                          <ItemTitle className="w-auto whitespace-normal [-webkit-line-clamp:unset]">
                            {event.name}
                          </ItemTitle>
                          {event.description ? (
                            <ItemDescription className="line-clamp-none text-xs">
                              {event.description}
                            </ItemDescription>
                          ) : null}
                        </ItemContent>
                        <ItemActions>
                          <IconPlus
                            aria-hidden
                            className="size-4 text-muted-foreground"
                          />
                        </ItemActions>
                      </Item>
                    </div>
                  ))}
                </div>
              ) : app.note ? null : (
                <p className="text-muted-foreground text-sm">
                  {app.title} has no events that can start a routine.
                </p>
              )}
            </TabsContent>
          ))}
        </Tabs>
      )}
      {make.error ? (
        <p className="text-destructive text-sm" role="alert">
          {failureSaid(make.error)}
        </p>
      ) : null}
      {/*
       * The Bot's own Connectors tab, beside this one in Bot admin, by the Bot's id: never the old
       * Bot page by an agent id, which only forwards here for some people and leaves the rest on
       * a page without the Bot's connectors.
       */}
      <Link
        className="w-fit font-medium text-primary text-sm underline-offset-4 hover:underline"
        data-connect-another-app=""
        params={{ botId }}
        to="/bot-admin/$botId/connectors"
      >
        Manage this Bot's connectors
      </Link>
    </section>
  );
}
