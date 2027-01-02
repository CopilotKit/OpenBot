import { formatDateTime } from "@openbot/shared/time-text";
import {
  type UseQueryResult,
  useMutation,
  useMutationState,
  useQuery,
} from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { AdminComponentPreview } from "@/components/component-preview";
import { IconChevronRight } from "@/components/icons";
import {
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import {
  type RosterGlance,
  useRosterGlance,
} from "@/components/manage/paged-bots";
import { SettingsItemBackground } from "@/components/settings/background";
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
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useBotListScope } from "@/lib/agents/list-scope";
import { type AgentProfile, botsByIdQueryOptions } from "@/lib/agents/queries";
import {
  componentWriteKey,
  saveComponentDraftMutationOptions,
  setComponentFunctionMutationOptions,
  setComponentPublishedMutationOptions,
} from "@/lib/components/mutations";
import {
  type ComponentRecord,
  componentFunctionsQueryOptions,
  componentListQueryOptions,
  type DataFunctionSummary,
  PLAYGROUND_KIND,
} from "@/lib/components/queries";
import { RENDERABLE_NAMES } from "@/lib/copilot/gallery-registry";
import { failureSaid, loadFailure, loadFailureText } from "@/lib/load-failure";
import { NotReadYet } from "@/lib/value-unknown";
import { queryClient } from "@/query-client";

const BOTS_FAILED = "Couldn't load your Bots. Try again in a moment.";
const FUNCTIONS_FAILED =
  "Couldn't load the data functions. Try again in a moment.";

/**
 * Governance for one compiled component: publication, per-Bot grants, the model-facing description,
 * and which data functions it may read.
 */
/** The same way back from every state this route can be in. */
const BACK = {
  label: "UI components",
  linkProps: { to: "/admin/components" },
} as const;

export const Route = createFileRoute("/_authed/admin/components/$name")({
  component: RouteComponent,
});

function RouteComponent() {
  const { name } = Route.useParams();
  const components = useQuery(componentListQueryOptions());
  const scope = useBotListScope();
  /*
   * Not every Bot in the organization, which under Admin is tens of thousands: the first page, which
   * in most organizations holds them all, and the Bots this component is withheld from by id.
   */
  const roster = useRosterGlance(scope);
  const withheldFrom = components.data?.find(
    (entry) => entry.name === name,
  )?.withheldFrom;
  const withheldBots = useQuery({
    ...botsByIdQueryOptions(withheldFrom ?? [], scope),
    // Only once the first page says it isn't every Bot: in most organizations it is.
    enabled:
      !roster.pending &&
      roster.whole === null &&
      (withheldFrom?.length ?? 0) > 0,
  });
  const dataFunctions = useQuery(componentFunctionsQueryOptions(name));

  const setFunction = useMutation(
    setComponentFunctionMutationOptions(queryClient),
  );
  const setPublished = useMutation(
    setComponentPublishedMutationOptions(queryClient),
  );
  const saveDraft = useMutation(saveComponentDraftMutationOptions(queryClient));
  /*
   * Which data functions of this component have a write out: each switch waits on its own alone,
   * so turning one on leaves the others free.
   */
  const functionWrites = useMutationState({
    filters: { mutationKey: componentWriteKey, status: "pending" },
    select: (write) =>
      write.state.variables as
        | { name?: string; functionName?: string }
        | undefined,
  });

  /*
   * Read out of the list rather than held in state, so a change made here is reflected here.
   */
  const component = components.data?.find((entry) => entry.name === name);

  /*
   * Pending first, never "no such component" while the list is still in flight: that says something
   * false about a component that is about to appear. Loading after a moment, and the failure
   * offline or while it is asked again.
   */
  if (components.isPending)
    return (
      <PageShell backButton={BACK} title="Components">
        <NotReadYet
          className="mt-8"
          loading="Loading components"
          read={components}
          rows={3}
          said="Couldn't load components. Try again in a moment."
        />
      </PageShell>
    );

  if (components.error) {
    return (
      <PageShell backButton={BACK} title="Components">
        <p className="mt-8 text-destructive text-sm" role="alert">
          {loadFailure(
            components.error,
            "Couldn't load components. Try again in a moment.",
          )}
        </p>
      </PageShell>
    );
  }

  if (!component) {
    /*
     * A name in the URL is a claim, not a promise: it can be stale, mistyped, or a component this
     * build no longer ships.
     */
    return (
      <PageShell
        backButton={BACK}
        description="There is no component with that name."
        title="No such component"
      >
        <Empty className="mt-12 min-h-[30dvh] border border-dashed">
          <EmptyHeader>
            <EmptyTitle>{name}</EmptyTitle>
            <EmptyDescription className="text-pretty">
              It may have been renamed, or this deployment no longer ships it.
            </EmptyDescription>
          </EmptyHeader>
          <Button
            render={<Link to="/admin/components" />}
            size="sm"
            variant="outline"
          >
            Back to components
          </Button>
        </Empty>
      </PageShell>
    );
  }

  return (
    /*
     * Keyed on the name so the draft is seeded from the component actually being looked at. The
     * route component is reused when only the parameter changes, so without it the text held from
     * the last one opened would be what a save wrote back.
     */
    <ComponentDetail
      component={component}
      grantSummary={availableTo(component, roster, withheldBots)}
      dataFunctions={dataFunctions.data}
      dataFunctionsError={dataFunctions.error}
      // The last refusal of Published or the description: pressing one clears what the other said.
      failure={setPublished.error ?? saveDraft.error}
      functionFailure={setFunction.error}
      functionPending={(functionName) =>
        functionWrites.some(
          (write) =>
            write?.name === name && write.functionName === functionName,
        )
      }
      key={component.name}
      onPublish={(published) => {
        // Only a refusal is cleared: a write still out keeps its control waiting.
        if (saveDraft.isError) saveDraft.reset();
        setPublished.mutate({ name, published });
      }}
      onSaveDraft={(description) => {
        if (setPublished.isError) setPublished.reset();
        saveDraft.mutate({ component, description });
      }}
      onSetFunction={(functionName, granted) =>
        setFunction.mutate({ functionName, granted, name })
      }
      publishing={setPublished.isPending}
    />
  );
}

/**
 * The "Available to" row's summary. Where every Bot came on the first page, exactly as it always was:
 * "All 6 Bots", "4 of 6 Bots". Past that the total isn't known without reading every Bot, so it
 * counts the Bots it is withheld from, read by id: "All Bots", or "Off for 3 Bots". A Bot hidden
 * from this person's list isn't counted, as it isn't listed. Empty while a read is in flight, and a
 * read that failed is said, never drawn as no Bots.
 */
function availableTo(
  component: ComponentRecord,
  roster: RosterGlance,
  withheldBots: UseQueryResult<AgentProfile[]>,
): string {
  const withheld = new Set(component.withheldFrom);
  if (roster.pending) return "";
  if (roster.whole) {
    const bots = roster.whole.shown;
    const granted = bots.filter((bot) => !withheld.has(bot.id));
    return bots.length === 0
      ? "No Bots yet"
      : granted.length === bots.length
        ? `All ${bots.length} Bots`
        : granted.length === 0
          ? "No Bots"
          : `${granted.length} of ${bots.length} Bots`;
  }
  if (roster.error) return loadFailureText(roster.error, BOTS_FAILED);
  if (withheld.size === 0) return "All Bots";
  if (withheldBots.isPending) return "";
  if (withheldBots.error)
    return loadFailureText(withheldBots.error, BOTS_FAILED);
  const off = withheldBots.data.filter(
    (bot) => withheld.has(bot.id) && !bot.hidden,
  ).length;
  return off === 0
    ? "All Bots"
    : `Off for ${off} ${off === 1 ? "Bot" : "Bots"}`;
}

/** Which sub-dialog is open, if any. */
type Sheet = "description" | "functions" | null;

/**
 * A row that states something and cannot be changed. No chevron, because there is nothing behind it.
 */
function FactRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Item size="sm">
      <ItemContent>
        <ItemTitle>{label}</ItemTitle>
      </ItemContent>
      <ItemActions className="text-muted-foreground text-sm">
        {children}
      </ItemActions>
    </Item>
  );
}

/**
 * A row whose detail is a dialog. The whole row is the button, as it is in the settings screens this
 * follows — a chevron on the right announces where it goes, but it is not the only thing you can hit.
 */
function SheetRow({
  label,
  summary,
  onOpen,
  testId,
}: {
  label: string;
  summary: string;
  onOpen: () => void;
  testId: string;
}) {
  return (
    <Item
      className="w-full text-left"
      /*
       * No children on the render element. `useRender` merges props, and children given here would
       * replace the row's own — which is how this first drew as three empty rows. The button takes
       * its accessible name from the title and summary inside instead.
       */
      render={<button data-testid={testId} onClick={onOpen} type="button" />}
      size="sm"
    >
      <ItemContent>
        <ItemTitle>{label}</ItemTitle>
        <ItemDescription>{summary}</ItemDescription>
      </ItemContent>
      <ItemActions>
        <IconChevronRight className="size-4 text-muted-foreground" />
      </ItemActions>
    </Item>
  );
}

/**
 * One component in full: what it is, what it looks like, what the model is told about it, and who
 * may use it.
 *
 * Settings-screen shape rather than a form. Each row states where something stands and, if it can be
 * changed, opens a dialog to change it; nothing is saved by a button at the bottom of the page,
 * because there is no page-level state to save. Publication and the grants take effect as they are
 * switched, and the description is the one thing held while it is being typed — which is why it is
 * the only dialog with a Cancel.
 */
function ComponentDetail({
  component,
  grantSummary,
  dataFunctions: dataFunctionsRead,
  dataFunctionsError,
  failure,
  functionFailure,
  functionPending,
  onSetFunction,
  onPublish,
  onSaveDraft,
  publishing,
}: {
  component: ComponentRecord;
  /** What the "Available to" row says (`availableTo`). */
  grantSummary: string;
  /** Why Published or the description went back, in the server's words: they move from the press. */
  failure: Error | null;
  /** Why a data function's switch went back, said in the dialog it is in. */
  functionFailure: Error | null;
  /** Whether this data function's switch has a write out. */
  functionPending: (functionName: string) => boolean;
  /** Published has a write out: it waits, dimmed, until the server has answered. */
  publishing: boolean;
  /** Undefined until the read answers, and when it failed (`dataFunctionsError`). */
  dataFunctions: DataFunctionSummary[] | undefined;
  dataFunctionsError: unknown;
  onSetFunction: (functionName: string, granted: boolean) => void;
  onPublish: (published: boolean) => void;
  onSaveDraft: (description: string) => void;
}) {
  const [sheet, setSheet] = useState<Sheet>(null);
  const [draft, setDraft] = useState(component.draftDescription);
  const heldFunctions = new Set(component.functions);
  const renderable =
    RENDERABLE_NAMES.has(component.name) || component.kind === PLAYGROUND_KIND;
  /*
   * A read that failed is said, never drawn as an empty list: "No Bots yet" and "no data functions"
   * were what this page said about an OpenBot that has both when the read didn't answer.
   */
  const functionsFailed =
    dataFunctionsRead === undefined && Boolean(dataFunctionsError);
  const dataFunctions = dataFunctionsRead ?? [];

  const held = dataFunctions.filter((fn) => heldFunctions.has(fn.name));

  const functionSummary = functionsFailed
    ? loadFailureText(dataFunctionsError, FUNCTIONS_FAILED)
    : dataFunctionsRead === undefined
      ? ""
      : dataFunctions.length === 0
        ? "This deployment has no data functions"
        : held.length === 0
          ? "Nothing. It shows only what the Bot passes it."
          : held.map((fn) => fn.name).join(", ");

  return (
    <PageShell
      backButton={BACK}
      description={
        component.publishedDescription ?? "Not published. No Bot can see it."
      }
      title={component.title}
    >
      {/*
       * The render at the top of the page. Bordered and rounded rather than bleeding to the edges:
       * inside a prose column that is what the tiles do, and a page has no dialog edge to reach for.
       */}
      <div className="relative mt-8 aspect-[2/1] overflow-hidden rounded-lg border border-border bg-card">
        <div className="absolute inset-0">
          <SettingsItemBackground className="h-full w-full" />
        </div>
        <div className="absolute inset-0 z-10">
          <AdminComponentPreview kind={component.kind} name={component.name} />
        </div>
      </div>

      <PageSection
        description="Describe this component and choose which Bots can display it."
        title="Configuration"
      >
        {failure ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {failureSaid(failure)}
          </p>
        ) : null}
        <PageRows>
          {/*
           * First, and only when it applies: a component this build cannot draw is a fact that
           * outranks everything under it, because none of it can have any effect.
           */}
          {renderable ? null : (
            <>
              <Item size="sm">
                <ItemContent>
                  <ItemTitle>Not in this build</ItemTitle>
                  <ItemDescription>
                    OpenBot can't draw it. The settings below have no effect.
                  </ItemDescription>
                </ItemContent>
              </Item>
              <Separator />
            </>
          )}

          <Item size="sm">
            <ItemContent>
              <ItemTitle>Published</ItemTitle>
              <ItemDescription>
                {component.published
                  ? "Bots can answer with it."
                  : "No Bot can use it."}
                {component.hasUnpublishedChanges
                  ? " The description has unpublished changes."
                  : null}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <Switch
                aria-label="Published"
                checked={component.published}
                data-testid={`publish-${component.name}`}
                disabled={publishing}
                onCheckedChange={onPublish}
              />
            </ItemActions>
          </Item>

          <Separator />

          <SheetRow
            label="Description"
            onOpen={() => setSheet("description")}
            summary={component.draftDescription || "Nothing yet"}
            testId={`description-${component.name}`}
          />

          <Separator />

          {/*
           * A screen of its own, not a dialog: it lists every Bot in the organization, each person's
           * own copy of a starter Bot among them, and names whose each one is.
           */}
          <Item
            className="w-full text-left"
            /* No children on the render element: they would replace the row's own. */
            render={
              <Link
                data-testid={`grants-${component.name}`}
                params={{ name: component.name }}
                to="/admin/components/$name/bots"
              />
            }
            size="sm"
          >
            <ItemContent>
              <ItemTitle>Available to</ItemTitle>
              <ItemDescription>{grantSummary}</ItemDescription>
            </ItemContent>
            <ItemActions>
              <IconChevronRight className="size-4 text-muted-foreground" />
            </ItemActions>
          </Item>

          <Separator />

          <SheetRow
            label="Can read"
            onOpen={() => setSheet("functions")}
            summary={functionSummary}
            testId={`functions-${component.name}`}
          />
        </PageRows>
      </PageSection>

      <PageSection title="Details">
        <PageRows>
          <FactRow label="Kind">{component.kind}</FactRow>
          <Separator />
          <FactRow label="Called as">
            <code className="rounded bg-foreground/5 px-1.5 py-0.5 text-xs">
              {component.name}
            </code>
          </FactRow>
          <Separator />
          <FactRow label="Last changed">
            {formatDateTime(component.updatedAt)}
            {component.updatedBy ? ` by ${component.updatedBy}` : null}
          </FactRow>
        </PageRows>
      </PageSection>

      {/*
       * The one dialog holding state of its own, so the one with something to discard. The draft is
       * reset on close either way, so reopening reads what is actually stored rather than what was
       * abandoned.
       */}
      <Dialog
        onOpenChange={(open) => {
          if (!open) {
            setSheet(null);
            setDraft(component.draftDescription);
          }
        }}
        open={sheet === "description"}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Description</DialogTitle>
            <DialogDescription>
              What the model reads when it decides to use this. It has no effect
              until the component is published.
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="mt-4">
            <Textarea
              aria-label="Description"
              onChange={(event) => setDraft(event.target.value)}
              rows={6}
              value={draft}
            />
          </DialogBody>
          <DialogFooter className="mt-4">
            <Button
              onClick={() => {
                setSheet(null);
                setDraft(component.draftDescription);
              }}
              size="sm"
              variant="ghost"
            >
              Cancel
            </Button>
            <Button
              onClick={() => {
                onSaveDraft(draft);
                setSheet(null);
              }}
              size="sm"
            >
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        onOpenChange={(open) => !open && setSheet(null)}
        open={sheet === "functions"}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Can read</DialogTitle>
            <DialogDescription>
              The data this component can fetch to draw itself. This is separate
              from Available to. With all of these off, it shows only what the
              Bot passes it. Every read shows in Activity. Changes apply right
              away.
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="mt-4">
            {functionsFailed ? (
              <p className="text-destructive text-sm" role="alert">
                {loadFailure(dataFunctionsError, FUNCTIONS_FAILED)}
              </p>
            ) : dataFunctionsRead ===
              undefined ? null : dataFunctions.length === 0 ? (
              <p className="text-muted-foreground text-sm">
                This deployment has no data functions.
              </p>
            ) : (
              <div className="flex flex-col">
                {functionFailure ? (
                  <p className="mb-2 text-destructive text-sm" role="alert">
                    {failureSaid(functionFailure)}
                  </p>
                ) : null}
                {dataFunctions.map((fn, index) => {
                  const has = heldFunctions.has(fn.name);
                  return (
                    <div key={fn.name}>
                      {index === 0 ? null : <Separator />}
                      <Item size="sm">
                        <ItemContent>
                          <ItemTitle>{fn.name}</ItemTitle>
                          <ItemDescription>{fn.description}</ItemDescription>
                        </ItemContent>
                        <ItemActions>
                          <Switch
                            aria-label={fn.name}
                            checked={has}
                            data-testid={`function-${component.name}-${fn.name}`}
                            disabled={functionPending(fn.name)}
                            onCheckedChange={(next) =>
                              onSetFunction(fn.name, next)
                            }
                          />
                        </ItemActions>
                      </Item>
                    </div>
                  );
                })}
              </div>
            )}
          </DialogBody>
          <DialogFooter className="mt-4">
            <Button onClick={() => setSheet(null)} size="sm">
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageShell>
  );
}
