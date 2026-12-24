import { formatDateTime } from "@openbot/shared/time-text";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment, useId, useState } from "react";
import { IconPlugConnected, IconPlus } from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { SourcePicker } from "@/components/memory/source-picker";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemTitle,
} from "@/components/ui/item";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { type Failure, failureOf, failureSaid } from "@/lib/load-failure";
import {
  addMemorySourceMutationOptions,
  availableMemorySourcesQueryOptions,
  memorySourceActionMutationOptions,
  memorySourcesQueryOptions,
} from "@/lib/memory";
import { queryClient } from "@/query-client";

/**
 * Connected apps a Bot reads facts from. Given a Bot, only that Bot's sources, and a new one is that
 * Bot's without asking.
 *
 * Each source is a row; adding one is a dialog behind the section's action. The draft lives here
 * rather than in the dialog, so the Bot's read actions are already loaded when it opens.
 */
export function MemorySources({ agentId: fixedBot }: { agentId?: string }) {
  const sources = useQuery(memorySourcesQueryOptions());
  const bots = useQuery(agentListQueryOptions());
  const [adding, setAdding] = useState(false);
  const [pickedBot, setAgentId] = useState("");
  const agentId = fixedBot ?? pickedBot;
  const [toolRef, setToolRef] = useState("");
  const [title, setTitle] = useState("");
  const [args, setArgs] = useState<Record<string, string>>({});
  const [error, setError] = useState<Failure | null>(null);
  const id = useId();
  const tools = useQuery(availableMemorySourcesQueryOptions(agentId));
  const chosen = tools.data?.find((tool) => tool.ref === toolRef);
  // The Bot's apps hold nothing worth keeping in memory: say how to fix it, not an empty list.
  const nothingToRead = !!agentId && tools.data?.length === 0;
  const properties = chosen?.inputSchema.properties;
  const settings =
    properties && typeof properties === "object" && !Array.isArray(properties)
      ? Object.entries(properties).flatMap(([name, value]) =>
          value && typeof value === "object" && !Array.isArray(value)
            ? [
                {
                  name,
                  schema: value as {
                    type?: string;
                    title?: string;
                    description?: string;
                    enum?: unknown[];
                  },
                },
              ]
            : [],
        )
      : [];
  const required = Array.isArray(chosen?.inputSchema.required)
    ? chosen.inputSchema.required
    : [];
  const add = useMutation(addMemorySourceMutationOptions(queryClient));
  const action = useMutation(memorySourceActionMutationOptions(queryClient));
  const shown = (sources.data ?? []).filter(
    (source) => fixedBot === undefined || source.botId === fixedBot,
  );
  return (
    <PageSection
      action={
        <Button
          onClick={() => {
            // The draft is kept on purpose; the last attempt's failure is not.
            setError(null);
            add.reset();
            setAdding(true);
          }}
          size="sm"
          variant="ghost"
        >
          <IconPlus />
          Add source
        </Button>
      }
      description="A source copies records from a connector into this Bot's memory. Add one only for records you want this Bot to always have at hand. Sources refresh every 15 minutes, and only this Bot sees what they hold."
      title="Connector sources"
    >
      {sources.isPending ? null : sources.error ? (
        <p role="alert" className="mt-4 text-destructive text-sm">
          {failureSaid(sources.error)}
        </p>
      ) : shown.length === 0 ? (
        <PageEmpty
          action={
            <Button
              onClick={() => {
                // The draft is kept on purpose; the last attempt's failure is not.
                setError(null);
                add.reset();
                setAdding(true);
              }}
              size="sm"
              variant="outline"
            >
              <IconPlus />
              Add source
            </Button>
          }
          icon={IconPlugConnected}
          title="No sources yet"
        >
          Add one with Add source.
        </PageEmpty>
      ) : (
        <PageRows>
          {shown.map((source, index) => (
            <Fragment key={source.id}>
              {index > 0 ? <Separator /> : null}
              <Item size="sm">
                <ItemContent>
                  <ItemTitle>{source.title}</ItemTitle>
                  <ItemDescription>
                    {source.enabled
                      ? source.syncStatus === "succeeded"
                        ? "Up to date"
                        : source.syncStatus
                      : "Turned off"}
                    {source.lastSyncAt
                      ? ` · Last read ${formatDateTime(source.lastSyncAt)}`
                      : ""}
                  </ItemDescription>
                  {source.syncError && (
                    <p role="alert" className="text-destructive text-sm">
                      {source.syncError}
                    </p>
                  )}
                  {/* A set, so it wraps onto its own line rather than crowding the title. */}
                  <ItemFooter>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={!source.enabled || action.isPending}
                        onClick={() =>
                          action.mutate({ sourceId: source.id, name: "sync" })
                        }
                      >
                        Sync now
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          action.mutate({ sourceId: source.id, name: "remove" })
                        }
                      >
                        Remove
                      </Button>
                    </div>
                  </ItemFooter>
                </ItemContent>
                <ItemActions>
                  {/* Binary and immediate: it refreshes, or stops refreshing, when switched. */}
                  <Switch
                    aria-label={`Read ${source.title}`}
                    checked={source.enabled}
                    disabled={action.isPending}
                    onCheckedChange={(enabled) =>
                      action.mutate({
                        sourceId: source.id,
                        name: enabled ? "enable" : "disable",
                      })
                    }
                  />
                </ItemActions>
              </Item>
            </Fragment>
          ))}
        </PageRows>
      )}
      {action.error && (
        <p role="alert" className="mt-4 text-destructive text-sm">
          {failureSaid(action.error)}
        </p>
      )}
      <Dialog onOpenChange={setAdding} open={adding}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add a source</DialogTitle>
            <DialogDescription>
              A source keeps {fixedBot === undefined ? "a" : "this"} Bot up to
              date with records from one of its connectors, such as your GitHub
              issues or a Slack channel. OpenBot reads it now, then every 15
              minutes while it's on.
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="mt-4 overflow-y-auto">
            {/* The submit button is in the footer and reaches this form by id, so DialogBody stays a
                direct child of DialogContent and keeps scrolling. */}
            <form
              id={id}
              onSubmit={(event) => {
                event.preventDefault();
                try {
                  const values: Record<string, unknown> = {};
                  for (const setting of settings) {
                    const value = args[setting.name];
                    if (!value) continue;
                    if (
                      setting.schema.type === "number" ||
                      setting.schema.type === "integer"
                    ) {
                      const number = Number(value);
                      if (!Number.isFinite(number))
                        throw new Error(`Enter a number for ${setting.name}.`);
                      values[setting.name] = number;
                    } else if (setting.schema.type === "boolean")
                      values[setting.name] = value === "true";
                    else if (setting.schema.type === "array")
                      values[setting.name] = value
                        .split("\n")
                        .map((entry) => entry.trim())
                        .filter(Boolean);
                    else if (setting.schema.type === "object")
                      throw new Error(
                        "This one has settings OpenBot can't show. Choose another.",
                      );
                    else values[setting.name] = value;
                  }
                  setError(null);
                  add.mutate(
                    {
                      botId: agentId,
                      toolRef,
                      title,
                      args: values,
                    },
                    {
                      onSuccess: () => {
                        setTitle("");
                        setAdding(false);
                      },
                    },
                  );
                } catch (cause) {
                  setError(failureOf(cause, "Check the source settings."));
                }
              }}
            >
              <FieldGroup>
                {fixedBot === undefined ? (
                  <Field>
                    <FieldLabel htmlFor={`${id}-bot`}>Bot</FieldLabel>
                    <Select
                      items={bots.data?.map((bot) => ({
                        value: bot.id,
                        label: bot.name,
                      }))}
                      onValueChange={(value) => {
                        setAgentId(value ?? "");
                        setToolRef("");
                      }}
                      required
                      value={agentId || null}
                    >
                      <SelectTrigger className="w-full" id={`${id}-bot`}>
                        <SelectValue placeholder="Choose a Bot" />
                      </SelectTrigger>
                      <SelectContent>
                        {bots.data?.map((bot) => (
                          <SelectItem key={bot.id} value={bot.id}>
                            {bot.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                ) : null}
                {nothingToRead ? (
                  <PageEmpty
                    action={
                      <Button
                        render={
                          <Link params={{ agentId }} to="/bots/$agentId/apps" />
                        }
                        size="sm"
                        variant="outline"
                      >
                        Open Connectors
                      </Button>
                    }
                    icon={IconPlugConnected}
                    title="No connectors to read from"
                  >
                    Give this Bot access to a service that can provide records,
                    like Gmail, GitHub or Slack. Open Connectors in this Bot’s
                    settings.
                  </PageEmpty>
                ) : (
                  <Field>
                    <FieldLabel htmlFor={`${id}-action`}>
                      What to read
                    </FieldLabel>
                    <SourcePicker
                      disabled={!agentId || tools.isPending}
                      id={`${id}-action`}
                      onChange={(tool) => {
                        // A name the person typed stays; one taken from the last choice follows the new one.
                        if (!title.trim() || title === chosen?.title)
                          setTitle(tool.title);
                        setToolRef(tool.ref);
                        setArgs({});
                      }}
                      placeholder={
                        agentId && tools.isPending
                          ? "Loading…"
                          : agentId
                            ? "Choose what to read"
                            : "Choose a Bot first"
                      }
                      tools={tools.data ?? []}
                      value={toolRef}
                    />
                    {chosen?.description ? (
                      <FieldDescription>{chosen.description}</FieldDescription>
                    ) : null}
                  </Field>
                )}
                {nothingToRead ? null : (
                  <Field>
                    <FieldLabel htmlFor={`${id}-name`}>Source name</FieldLabel>
                    <Input
                      id={`${id}-name`}
                      required
                      maxLength={160}
                      value={title}
                      onChange={(event) => setTitle(event.target.value)}
                      placeholder="My project documents"
                    />
                  </Field>
                )}
                {settings.map(({ name, schema }) => (
                  <Field key={name}>
                    {/* `arg-` keeps a setting called `name` or `bot` off the fixed fields' ids. */}
                    <FieldLabel htmlFor={`${id}-arg-${name}`}>
                      {schema.title || name.replaceAll("_", " ")}
                      {required.includes(name) ? " *" : ""}
                    </FieldLabel>
                    {schema.type === "boolean" || schema.enum ? (
                      <Select
                        onValueChange={(value) =>
                          setArgs({ ...args, [name]: value ?? "" })
                        }
                        required={required.includes(name)}
                        value={args[name] || null}
                      >
                        <SelectTrigger
                          className="w-full"
                          id={`${id}-arg-${name}`}
                        >
                          <SelectValue placeholder="Choose a value" />
                        </SelectTrigger>
                        <SelectContent>
                          {(schema.enum ?? ["true", "false"]).map((value) => (
                            <SelectItem
                              key={String(value)}
                              value={String(value)}
                            >
                              {String(value)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    ) : (
                      <Input
                        id={`${id}-arg-${name}`}
                        type={
                          schema.type === "number" || schema.type === "integer"
                            ? "number"
                            : "text"
                        }
                        required={required.includes(name)}
                        value={args[name] ?? ""}
                        onChange={(event) =>
                          setArgs({ ...args, [name]: event.target.value })
                        }
                      />
                    )}
                    {schema.description && (
                      <FieldDescription>{schema.description}</FieldDescription>
                    )}
                  </Field>
                ))}
              </FieldGroup>
            </form>
            {(error || add.error || tools.error) && (
              <p role="alert" className="text-destructive text-sm">
                {failureSaid(error ?? add.error ?? tools.error)}
              </p>
            )}
          </DialogBody>
          <DialogFooter className="mt-4">
            <Button
              onClick={() => setAdding(false)}
              size="sm"
              variant="outline"
            >
              Cancel
            </Button>
            <Button
              disabled={add.isPending || !toolRef}
              form={id}
              size="sm"
              type="submit"
            >
              {add.isPending ? "Reading source…" : "Add and sync source"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageSection>
  );
}
