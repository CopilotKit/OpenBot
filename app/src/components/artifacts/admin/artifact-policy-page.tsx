import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useId, useState } from "react";
import { ArtifactCollaborationSection } from "@/components/admin/controls/artifact-collaboration-section";
import { TeamPage } from "@/components/edition/for-a-team";
import { IconChevronRight, IconClock } from "@/components/icons";
import {
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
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
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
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
import {
  type ArtifactPolicyChange,
  updateArtifactPolicyMutationOptions,
} from "@/lib/artifacts/sharing/mutations";
import {
  type ArtifactPolicy,
  artifactPolicyQueryOptions,
} from "@/lib/artifacts/sharing/queries";
import { useRedesign } from "@/lib/deployment/queries";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

const TITLE = "Artifacts";
const DESCRIPTION =
  "Choose how people can share the documents, decks and pages their Bots make, and how long earlier versions are kept.";

/** The switches that take access away from people, and so ask before they are turned off. */
export type Guarded = "publicLinks" | "outsideInvites";

/** The change that turns one guarded setting on or off. */
const guardedChange = (setting: Guarded, on: boolean): ArtifactPolicyChange =>
  setting === "publicLinks" ? { publicLinks: on } : { outsideInvites: on };

const CONFIRM: Record<
  Guarded,
  {
    title: string;
    description: string;
    keep: string;
    turnOff: string;
    /** What its page says when it is already off: nothing to turn off. */
    alreadyOff: string;
  }
> = {
  publicLinks: {
    title: "Turn off public links?",
    description:
      "Every public link in the organization stops working at once, and anyone outside it who has one open loses it. People in the organization can still open those artifacts. Turning this back on brings the links back.",
    keep: "Keep public links",
    turnOff: "Turn off public links",
    alreadyOff: "Public links are already off.",
  },
  outsideInvites: {
    title: "Turn off outside invitations?",
    description:
      "Everybody outside the organization loses access to artifacts at once, including people who already used their invitation. Turning this back on gives their access back.",
    keep: "Keep invitations",
    turnOff: "Turn off invitations",
    alreadyOff: "Outside invitations are already off.",
  },
};

/** Admin, Artifacts: the organization's artifact policy. A team page: the personal edition shares nothing. */
export function ArtifactPolicyPageInEveryEdition() {
  return (
    <TeamPage description={DESCRIPTION} title={TITLE}>
      <ArtifactPolicyPage />
    </TeamPage>
  );
}

export function ArtifactPolicyPage() {
  const policy = useQuery(artifactPolicyQueryOptions());
  return (
    <PageShell description={DESCRIPTION} title={TITLE}>
      {policy.isPending ? null : policy.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {loadFailure(
            policy.error,
            "Couldn't load the artifact settings. Try again in a moment.",
          )}
        </p>
      ) : (
        <PolicySections policy={policy.data} />
      )}
    </PageShell>
  );
}

function PolicySections({ policy }: { policy: ArtifactPolicy }) {
  const redesign = useRedesign();
  const navigate = useNavigate();
  const update = useMutation(updateArtifactPolicyMutationOptions(queryClient));
  const [confirming, setConfirming] = useState<Guarded | null>(null);
  const [retentionOpen, setRetentionOpen] = useState(false);
  const save = (change: ArtifactPolicyChange, onSuccess?: () => void) =>
    update.mutate(change, onSuccess ? { onSuccess } : undefined);
  /*
   * Turning one of these off takes access away, so it asks first: on a page of its own in the new
   * design (an address, a Back, room for what it does), in a dialog in today's.
   */
  const turn = (setting: Guarded, on: boolean) => {
    if (on) save(guardedChange(setting, true));
    else if (redesign)
      void navigate({
        to: "/admin/artifacts/turn-off/$setting",
        params: { setting: GUARDED_PATH[setting] },
      });
    else setConfirming(setting);
  };
  const publicOn = policy.publicLinksAvailable && policy.publicLinks;
  const confirm = confirming ? CONFIRM[confirming] : null;

  return (
    <>
      <PageSection
        description="These apply to every artifact in the organization, whoever made it."
        title="Sharing"
      >
        {update.error ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {failureSaid(update.error)}
          </p>
        ) : null}
        <PageRows>
          <Item size="sm">
            <ItemContent>
              <ItemTitle>Public links</ItemTitle>
              <ItemDescription className="line-clamp-none">
                {!policy.publicLinksAvailable
                  ? "This OpenBot has no public address, so artifacts can't be opened to anyone with the link."
                  : publicOn
                    ? "An artifact's owner can let anyone with its link view it, without signing in."
                    : "Off. Artifacts open only to people in the organization and the people invited."}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <Switch
                aria-label="Public links"
                checked={publicOn}
                disabled={!policy.publicLinksAvailable || update.isPending}
                onCheckedChange={(checked) => turn("publicLinks", checked)}
              />
            </ItemActions>
          </Item>
          <Separator />
          <Item size="sm">
            <ItemContent>
              <ItemTitle>Outside invitations</ItemTitle>
              <ItemDescription className="line-clamp-none">
                {policy.outsideInvites
                  ? "People can invite someone outside the organization by email to view an artifact."
                  : "Off. Nobody outside the organization can view an artifact."}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <Switch
                aria-label="Outside invitations"
                checked={policy.outsideInvites}
                disabled={update.isPending}
                onCheckedChange={(checked) => turn("outsideInvites", checked)}
              />
            </ItemActions>
          </Item>
          <Separator />
          <Item size="sm">
            <ItemContent>
              <ItemTitle>Connectors in artifacts</ItemTitle>
              <ItemDescription className="line-clamp-none">
                {policy.connectedApps
                  ? "An artifact's page can use the viewer's connectors, after asking them."
                  : "Off. Artifact pages can't use anybody's connectors."}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <Switch
                aria-label="Connectors in artifacts"
                checked={policy.connectedApps}
                disabled={update.isPending}
                onCheckedChange={(checked) => save({ connectedApps: checked })}
              />
            </ItemActions>
          </Item>
        </PageRows>
      </PageSection>
      <ArtifactCollaborationSection />
      <PageSection title="Version history">
        <PageRows>
          <Item
            render={
              redesign ? (
                <Link to="/admin/artifacts/versions" />
              ) : (
                <button onClick={() => setRetentionOpen(true)} type="button" />
              )
            }
            size="sm"
          >
            {redesign ? (
              <ItemMedia variant="icon">
                <IconClock />
              </ItemMedia>
            ) : null}
            <ItemContent>
              <ItemTitle>Earlier versions</ItemTitle>
              <ItemDescription>
                {retentionSummary(policy.retentionDays)}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <IconChevronRight className="size-4 text-muted-foreground" />
            </ItemActions>
          </Item>
        </PageRows>
      </PageSection>
      <Dialog
        onOpenChange={(next) => (next ? undefined : setConfirming(null))}
        open={confirm !== null}
      >
        <DialogContent>
          {confirm ? (
            <>
              <DialogHeader>
                <DialogTitle>{confirm.title}</DialogTitle>
                <DialogDescription>{confirm.description}</DialogDescription>
              </DialogHeader>
              <DialogFooter className="mt-4">
                <Button
                  onClick={() => setConfirming(null)}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  {confirm.keep}
                </Button>
                <Button
                  disabled={update.isPending}
                  onClick={() => {
                    if (confirming) save(guardedChange(confirming, false));
                    setConfirming(null);
                  }}
                  size="sm"
                  type="button"
                  variant="destructive"
                >
                  {confirm.turnOff}
                </Button>
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
      {retentionOpen ? (
        <RetentionDialog
          initial={policy.retentionDays}
          onClose={() => setRetentionOpen(false)}
          onSave={(retentionDays) =>
            save({ retentionDays }, () => setRetentionOpen(false))
          }
          saving={update.isPending}
        />
      ) : null}
    </>
  );
}

/** How long earlier versions are kept, as the row says it. */
export function retentionSummary(days: number | null): string {
  if (days === null) return "Every version is kept.";
  return `Kept for ${days} ${days === 1 ? "day" : "days"}. The latest version is always kept.`;
}

const KEEP_CHOICES = {
  forever: "Keep every version",
  days: "Keep for a number of days",
} as const;

/** How long to keep earlier versions, as typed: for good, or a number of days, and whether it is one. */
function useRetentionChoice(initial: number | null) {
  const [keep, setKeep] = useState<keyof typeof KEEP_CHOICES>(
    initial === null ? "forever" : "days",
  );
  const [value, setValue] = useState(String(initial ?? 90));
  const parsed = Number(value);
  const valid =
    keep === "forever" ||
    (value.trim() !== "" &&
      Number.isInteger(parsed) &&
      parsed >= 1 &&
      parsed <= 36500);
  return {
    keep,
    setKeep,
    value,
    setValue,
    valid,
    days: keep === "forever" ? null : parsed,
  };
}

/** The Keep choice and, when it is a number of days, the days. */
function RetentionFields({
  choice,
}: {
  choice: ReturnType<typeof useRetentionChoice>;
}) {
  const id = useId();
  const { keep, setKeep, value, setValue } = choice;
  return (
    <>
      <Field>
        <FieldLabel htmlFor={`${id}-keep`}>Keep</FieldLabel>
        <Select
          items={KEEP_CHOICES}
          onValueChange={(next) => {
            if (next === "forever" || next === "days") setKeep(next);
          }}
          value={keep}
        >
          <SelectTrigger className="w-full" id={`${id}-keep`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(Object.keys(KEEP_CHOICES) as (keyof typeof KEEP_CHOICES)[]).map(
              (choice) => (
                <SelectItem key={choice} value={choice}>
                  {KEEP_CHOICES[choice]}
                </SelectItem>
              ),
            )}
          </SelectContent>
        </Select>
      </Field>
      {keep === "days" ? (
        <Field>
          <FieldLabel htmlFor={`${id}-days`}>Days</FieldLabel>
          <Input
            id={`${id}-days`}
            inputMode="numeric"
            onChange={(event) => setValue(event.target.value)}
            value={value}
          />
          <FieldDescription>
            From 1 to 36,500. A version is kept this long after a newer one
            replaces it.
          </FieldDescription>
        </Field>
      ) : null}
    </>
  );
}

/** How long earlier versions are kept, in today's design: a dialog. Mounted only while open. */
function RetentionDialog({
  initial,
  onClose,
  onSave,
  saving,
}: {
  initial: number | null;
  onClose: () => void;
  onSave: (days: number | null) => void;
  saving: boolean;
}) {
  const choice = useRetentionChoice(initial);
  return (
    <Dialog onOpenChange={(next) => (next ? undefined : onClose())} open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Earlier versions</DialogTitle>
          <DialogDescription>
            Versions older than this are deleted. The latest version of every
            artifact is always kept.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="mt-4 flex flex-col gap-4">
          <RetentionFields choice={choice} />
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button onClick={onClose} size="sm" type="button" variant="outline">
            Cancel
          </Button>
          <Button
            disabled={!choice.valid || saving}
            onClick={() => onSave(choice.days)}
            size="sm"
            type="button"
          >
            {saving ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The address word for each setting that asks before it is turned off. */
export const GUARDED_PATH: Record<Guarded, string> = {
  publicLinks: "public-links",
  outsideInvites: "outside-invites",
};

export function guardedOf(path: string): Guarded | null {
  if (path === GUARDED_PATH.publicLinks) return "publicLinks";
  if (path === GUARDED_PATH.outsideInvites) return "outsideInvites";
  return null;
}

/** The settings page's danger colours in the new design, beside today's `destructive`. */
const PAGE_DANGER_BUTTON = "border-page-danger bg-page-danger text-background";
const PAGE_DANGER_TEXT = "text-page-danger";

/** Policy loaded, or what a page says instead while it isn't. */
function usePolicy() {
  return useQuery(artifactPolicyQueryOptions());
}

function PolicyUnread({ error }: { error: unknown }) {
  const redesign = useRedesign();
  return (
    <p
      className={cn(
        "mt-4 text-sm",
        redesign ? PAGE_DANGER_TEXT : "text-destructive",
      )}
      role="alert"
    >
      {loadFailure(
        error,
        "Couldn't load the artifact settings. Try again in a moment.",
      )}
    </p>
  );
}

/**
 * The new design's page for turning off public links or outside invitations: what it does to the
 * people who have access now, then Keep and Turn off. Turned off, it goes back to Artifacts.
 */
export function ArtifactTurnOffPage({ setting }: { setting: Guarded }) {
  const navigate = useNavigate();
  const policy = usePolicy();
  const update = useMutation(updateArtifactPolicyMutationOptions(queryClient));
  const confirm = CONFIRM[setting];
  const back = () => navigate({ to: "/admin/artifacts", replace: true });
  const on = policy.data
    ? setting === "publicLinks"
      ? policy.data.publicLinksAvailable && policy.data.publicLinks
      : policy.data.outsideInvites
    : false;
  return (
    <PageShell
      backButton={{ label: TITLE, linkProps: { to: "/admin/artifacts" } }}
      title={confirm.title}
    >
      {policy.isPending ? null : policy.error ? (
        <PolicyUnread error={policy.error} />
      ) : (
        <>
          <p className="max-w-prose text-muted-foreground text-sm">
            {on ? confirm.description : confirm.alreadyOff}
          </p>
          {update.error ? (
            <p className={cn("mt-4 text-sm", PAGE_DANGER_TEXT)} role="alert">
              {failureSaid(update.error)}
            </p>
          ) : null}
          <div className="mt-4 flex justify-end gap-3">
            <Button
              render={(props) => <Link {...props} to="/admin/artifacts" />}
              size="sm"
              variant="ghost"
            >
              {on ? confirm.keep : "Back to Artifacts"}
            </Button>
            {on ? (
              <Button
                className={PAGE_DANGER_BUTTON}
                disabled={update.isPending}
                onClick={() =>
                  update.mutate(guardedChange(setting, false), {
                    onSuccess: back,
                  })
                }
                size="sm"
                variant="destructive"
              >
                {confirm.turnOff}
              </Button>
            ) : null}
          </div>
        </>
      )}
    </PageShell>
  );
}

/** The new design's page for how long earlier versions are kept. Saved, it goes back to Artifacts. */
export function ArtifactVersionsPage() {
  const policy = usePolicy();
  return (
    <PageShell
      backButton={{ label: TITLE, linkProps: { to: "/admin/artifacts" } }}
      description="The latest version is always kept. Choose how long to keep an earlier version after a new one replaces it."
      title="Earlier versions"
    >
      {policy.isPending ? null : policy.error ? (
        <PolicyUnread error={policy.error} />
      ) : (
        <VersionsForm initial={policy.data.retentionDays} />
      )}
    </PageShell>
  );
}

function VersionsForm({ initial }: { initial: number | null }) {
  const navigate = useNavigate();
  const update = useMutation(updateArtifactPolicyMutationOptions(queryClient));
  const choice = useRetentionChoice(initial);
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!choice.valid) return;
        update.mutate(
          { retentionDays: choice.days },
          {
            onSuccess: () =>
              navigate({ to: "/admin/artifacts", replace: true }),
          },
        );
      }}
    >
      <RetentionFields choice={choice} />
      {update.error ? (
        <p className={cn("text-sm", PAGE_DANGER_TEXT)} role="alert">
          {failureSaid(update.error)}
        </p>
      ) : null}
      <div className="flex justify-end gap-3">
        <Button
          render={(props) => <Link {...props} to="/admin/artifacts" />}
          size="sm"
          variant="ghost"
        >
          Cancel
        </Button>
        <Button
          disabled={!choice.valid || update.isPending}
          size="sm"
          type="submit"
        >
          {update.isPending ? "Saving…" : "Save"}
        </Button>
      </div>
    </form>
  );
}
