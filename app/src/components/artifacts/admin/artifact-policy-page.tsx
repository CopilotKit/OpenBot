import { useMutation, useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { ArtifactCollaborationSection } from "@/components/admin/controls/artifact-collaboration-section";
import { TeamPage } from "@/components/edition/for-a-team";
import {
  IconApps,
  IconChevronRight,
  IconHistory,
  IconMailShare,
  IconWorld,
} from "@/components/icons";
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
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { queryClient } from "@/query-client";

const TITLE = "Artifacts";
const DESCRIPTION =
  "Choose how people can share the documents, decks and pages their Bots make, and how long earlier versions are kept.";

/** The switches that take access away from people, and so ask before they are turned off. */
type Guarded = "publicLinks" | "outsideInvites";

const CONFIRM: Record<
  Guarded,
  { title: string; description: string; keep: string; turnOff: string }
> = {
  publicLinks: {
    title: "Turn off public links?",
    description:
      "Every public link in the organization stops working at once, and anyone outside it who has one open loses it. People in the organization can still open those artifacts. Turning this back on brings the links back.",
    keep: "Keep public links",
    turnOff: "Turn off public links",
  },
  outsideInvites: {
    title: "Turn off outside invitations?",
    description:
      "Everybody outside the organization loses access to artifacts at once, including people who already used their invitation. Turning this back on gives their access back.",
    keep: "Keep invitations",
    turnOff: "Turn off invitations",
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
  const update = useMutation(updateArtifactPolicyMutationOptions(queryClient));
  const [confirming, setConfirming] = useState<Guarded | null>(null);
  const [retentionOpen, setRetentionOpen] = useState(false);
  const save = (change: ArtifactPolicyChange, onSuccess?: () => void) =>
    update.mutate(change, onSuccess ? { onSuccess } : undefined);
  const turn = (setting: Guarded, on: boolean) => {
    if (on) save({ [setting]: true });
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
            <ItemMedia variant="icon">
              <IconWorld />
            </ItemMedia>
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
            <ItemMedia variant="icon">
              <IconMailShare />
            </ItemMedia>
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
            <ItemMedia variant="icon">
              <IconApps />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>Connected apps in artifacts</ItemTitle>
              <ItemDescription className="line-clamp-none">
                {policy.connectedApps
                  ? "An artifact's page can use the viewer's connected apps, after asking them."
                  : "Off. Artifact pages can't use anybody's apps."}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <Switch
                aria-label="Connected apps in artifacts"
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
              <button onClick={() => setRetentionOpen(true)} type="button" />
            }
            size="sm"
          >
            <ItemMedia variant="icon">
              <IconHistory />
            </ItemMedia>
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
                    if (confirming) save({ [confirming]: false });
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

/** How long earlier versions are kept: for good, or a number of days. Mounted only while open. */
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
  const id = useId();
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
                {(
                  Object.keys(KEEP_CHOICES) as (keyof typeof KEEP_CHOICES)[]
                ).map((choice) => (
                  <SelectItem key={choice} value={choice}>
                    {KEEP_CHOICES[choice]}
                  </SelectItem>
                ))}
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
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button onClick={onClose} size="sm" type="button" variant="outline">
            Cancel
          </Button>
          <Button
            disabled={!valid || saving}
            onClick={() => onSave(keep === "forever" ? null : parsed)}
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
