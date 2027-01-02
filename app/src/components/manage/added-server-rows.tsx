import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  BotsLoseAccess,
  useBotsLoseAccess,
} from "@/components/plugins/bots-lose-access";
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
import {
  AUDIENCE_MEANS,
  type AddedServerAudience,
  addedByMe,
  addedServerControls,
  audienceLabel,
  audienceOf,
  everyoneLabel,
} from "@/lib/apps/added-server";
import {
  removePluginServerMutationOptions,
  setAppVisibilityMutationOptions,
} from "@/lib/apps/mutations";
import type { App } from "@/lib/api/generated/model";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import {
  deploymentCapabilitiesQueryOptions,
  useOffersAppsNarrowingPreviewAllChanges,
} from "@/lib/deployment/queries";
import { useAppsOpen } from "@/lib/enterprise/apps-open";
import { appsNarrowingPreviewQueryOptions } from "@/lib/enterprise/queries";
import { type Failure, failureSaid } from "@/lib/load-failure";
import { useCurrentOrganizationInWords } from "@/lib/organizations/queries";

/**
 * A SERVER ADDED BY ITS ADDRESS, ON ITS OWN PAGE: who it is for, and Delete. Rows for a `PageRows`,
 * each after a `Separator` but the first, drawn on the app's page under Apps and on Admin's.
 *
 * In place of the "On for everyone" switch ("on for your Bots" in the personal edition), whose off
 * deleted the server: it read as a choice of who the server is for, and on OpenBot Cloud an owner
 * turned it off to keep a server to himself and lost it for everyone, twice. Claude keeps the same
 * two apart: who a custom connector is for is set where it is added, and removing it is a step of
 * its own. Here, changing who it is for never deletes it, and Delete always asks, saying who loses it.
 *
 * Who may do what is the server's rule (`addedServerControls`); a row that can't be changed says
 * what it is and offers nothing. The personal edition has one person, so it is Delete alone.
 */
export function AddedServerRows({
  server,
  onDeleted,
}: {
  server: App;
  /** Where the page goes once it is deleted: back to the list it was opened from. */
  onDeleted: () => unknown;
}) {
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  return (
    <>
      <AddedServerAudienceRow server={server} />
      <AddedServerDeleteRow
        onDeleted={onDeleted}
        separator={personal ? undefined : "before"}
        server={server}
      />
    </>
  );
}

/** Who is looking, and what they may do with this server, by the server's rule. */
function useAddedServer(server: App) {
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const me = useQuery(currentUserQueryOptions()).data;
  const appsOpen = useAppsOpen();
  // Said as "Everyone in …" and "Everyone else in …", never the label "Personal".
  const organizationName = useCurrentOrganizationInWords();
  const audience = audienceOf(server);
  const admin = isOrganizationAdmin(me?.role);
  const controls = personal
    ? { mayMakePrivate: false, mayMakePublic: false, mayDelete: true }
    : addedServerControls({
        audience,
        admin,
        addedByMe: addedByMe(server.addedBy, me?.email),
        appsOpen,
      });
  return { personal, admin, audience, organizationName, controls };
}

/** Who it is for, in the team edition. Nothing in the personal edition, which has one person. */
export function AddedServerAudienceRow({ server }: { server: App }) {
  const { personal, admin, audience, organizationName, controls } =
    useAddedServer(server);
  if (personal) return null;
  return (
    <AudienceRow
      admin={admin}
      audience={audience}
      mayMakePrivate={controls.mayMakePrivate}
      mayMakePublic={controls.mayMakePublic}
      organizationName={organizationName}
      server={server}
    />
  );
}

/** Delete, for whoever may delete it, after a `Separator` where `separator` says so. */
export function AddedServerDeleteRow({
  server,
  onDeleted,
  separator,
}: {
  server: App;
  onDeleted: () => unknown;
  separator?: "before";
}) {
  const { personal, audience, organizationName, controls } =
    useAddedServer(server);
  if (!controls.mayDelete) return null;
  return (
    <>
      {separator === "before" ? <Separator /> : null}
      <DeleteRow
        audience={personal ? null : audience}
        onDeleted={onDeleted}
        organizationName={organizationName}
        server={server}
      />
    </>
  );
}

/**
 * Who it is for: two named choices that write on pick, as a Bot's Visibility row does. Just me
 * from everyone asks first, because it takes the server from everybody else; everyone from Just me
 * gives it and takes nothing, so it is made at once.
 */
function AudienceRow({
  server,
  audience,
  admin,
  mayMakePrivate,
  mayMakePublic,
  organizationName,
}: {
  server: App;
  audience: AddedServerAudience;
  admin: boolean;
  mayMakePrivate: boolean;
  mayMakePublic: boolean;
  organizationName: string | undefined;
}) {
  const [asking, setAsking] = useState(false);
  // The error itself, not its words, so a hold is drawn calmly (lib/load-failure.tsx).
  const [error, setError] = useState<Failure | null>(null);
  const queryClient = useQueryClient();
  const change = useMutation({
    ...setAppVisibilityMutationOptions(queryClient),
    onSuccess: () => setAsking(false),
    // Said under the row, so the question closes onto it.
    onError: (thrown: Error) => {
      setAsking(false);
      setError(thrown);
    },
  });
  const everyone = everyoneLabel(organizationName);
  const mayChange = mayMakePrivate || mayMakePublic;
  return (
    <Item data-testid="added-server-audience" size="sm">
      <ItemContent>
        <ItemTitle>Who it's for</ItemTitle>
        {/* Whole, never cut off beside the choice on a phone: it is what the choice means. */}
        <ItemDescription className="line-clamp-none">
          {AUDIENCE_MEANS[audience]}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        {mayChange ? (
          <Select
            disabled={change.isPending}
            // The label map, so the closed trigger says "Just me" rather than the raw value.
            items={{ private: "Just me", public: everyone }}
            onValueChange={(next) => {
              if (next === audience) return;
              setError(null);
              if (next === "private") setAsking(true);
              else change.mutate({ serverId: server.id, visibility: "public" });
            }}
            value={audience}
          >
            <SelectTrigger
              aria-label={`Who ${server.title} is for`}
              className="max-w-48"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="private">Just me</SelectItem>
              {/* Only an admin makes a server everyone's; the server refuses anybody else. */}
              {mayMakePublic || audience === "public" ? (
                <SelectItem value="public">{everyone}</SelectItem>
              ) : null}
            </SelectContent>
          </Select>
        ) : (
          <span className="text-muted-foreground text-sm">
            {audienceLabel(audience, organizationName)}
          </span>
        )}
      </ItemActions>
      {error ? (
        <ItemFooter>
          <p className="text-destructive text-sm" role="alert">
            {failureSaid(error)}
          </p>
        </ItemFooter>
      ) : null}
      {asking ? (
        <JustMeDialog
          admin={admin}
          changing={change.isPending}
          onCancel={() => setAsking(false)}
          onConfirm={() =>
            change.mutate({ serverId: server.id, visibility: "private" })
          }
          organizationName={organizationName}
          server={server}
        />
      ) : null}
    </Item>
  );
}

/**
 * Just me, asked first. It takes the server from every Bot the person doesn't own, an admin's
 * included, and making it everyone's again later gives none of that back. So, where the server says
 * `appsNarrowingPreviewAllChanges`, it says how many Bots lose it first (`BotsLoseAccess`), the way
 * keeping a connector to admins says it.
 *
 * Mounted only while open, so the count is asked afresh each time. Exported for its layout test
 * (apps-narrowing-rest-layout.test.tsx).
 */
export function JustMeDialog({
  server,
  admin,
  organizationName,
  changing,
  onCancel,
  onConfirm,
}: {
  server: Pick<App, "id" | "title">;
  admin: boolean;
  organizationName: string | undefined;
  changing: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const loss = useBotsLoseAccess(
    useOffersAppsNarrowingPreviewAllChanges(),
    appsNarrowingPreviewQueryOptions({ app: server.id, visibility: "private" }),
  );
  return (
    <Dialog onOpenChange={(next) => !next && onCancel()} open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Make {server.title} just yours?</DialogTitle>
          <DialogDescription>
            {`Everyone else in ${organizationName?.trim() || "the organization"} loses it. Their accounts are disconnected, and it's taken from every Bot you don't own. You and your Bots keep it.`}
            {admin
              ? null
              : " Only an admin can make it available to everyone again."}
          </DialogDescription>
        </DialogHeader>
        {loss.takesAway ? (
          <DialogBody className="mt-4 flex flex-col gap-3 overflow-y-auto">
            <BotsLoseAccess
              loss={loss}
              why="made just yours"
              notBack="Making it available to everyone again won't give it back to their Bots."
            />
          </DialogBody>
        ) : null}
        <DialogFooter className="mt-4">
          <Button onClick={onCancel} size="sm" variant="outline">
            Cancel
          </Button>
          <Button
            disabled={changing || loss.waiting}
            onClick={onConfirm}
            size="sm"
          >
            {changing ? "Changing…" : "Make it just mine"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Delete, which always asks, saying who loses it: just this person for a server that is just
 * theirs, everyone in the organization for one that is everyone's. A server added by its address
 * isn't kept anywhere once it is deleted, so it comes back only by adding it again.
 */
function DeleteRow({
  server,
  audience,
  organizationName,
  onDeleted,
}: {
  server: App;
  /** Null in the personal edition, where there is one person. */
  audience: AddedServerAudience | null;
  organizationName: string | undefined;
  onDeleted: () => unknown;
}) {
  const [asking, setAsking] = useState(false);
  const queryClient = useQueryClient();
  const remove = useMutation({
    ...removePluginServerMutationOptions(queryClient),
    onSuccess: async () => {
      setAsking(false);
      await onDeleted();
    },
  });
  const everyone = `everyone in ${organizationName?.trim() || "the organization"}`;
  const loses =
    audience === "private"
      ? "Only you and your Bots lose it."
      : audience === "public"
        ? `${everyoneLabel(organizationName)} loses it, with every Bot's access to its tools.`
        : "It's taken out of OpenBot, with every Bot's access to its tools.";
  return (
    <Item data-testid="added-server-delete" size="sm">
      <ItemContent>
        <ItemTitle>Delete {server.title}</ItemTitle>
        <ItemDescription className="line-clamp-none">{loses}</ItemDescription>
      </ItemContent>
      <ItemActions>
        <Button
          disabled={remove.isPending}
          onClick={() => {
            remove.reset();
            setAsking(true);
          }}
          size="sm"
          type="button"
          variant="destructive"
        >
          Delete
        </Button>
      </ItemActions>
      <Dialog
        onOpenChange={(next) => {
          if (!next) setAsking(false);
        }}
        open={asking && !remove.isSuccess}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {audience === "public"
                ? `Delete ${server.title} for everyone?`
                : `Delete ${server.title}?`}
            </DialogTitle>
            <DialogDescription data-testid="added-server-delete-who">
              {audience === "private"
                ? "It's just yours, so only you and your Bots lose it."
                : audience === "public"
                  ? `It's taken from ${everyone}, with every Bot's access to its tools.`
                  : "It's taken out of OpenBot, with every Bot's access to its tools."}{" "}
              To use it again, choose Add custom MCP connector.
            </DialogDescription>
          </DialogHeader>
          {remove.error ? (
            <DialogBody className="mt-4">
              <p className="text-destructive text-sm" role="alert">
                {failureSaid(remove.error)}
              </p>
            </DialogBody>
          ) : null}
          <DialogFooter className="mt-4">
            <Button
              onClick={() => setAsking(false)}
              size="sm"
              variant="outline"
            >
              Cancel
            </Button>
            <Button
              disabled={remove.isPending}
              onClick={() => remove.mutate(server.id)}
              size="sm"
              variant="destructive"
            >
              {remove.isPending ? "Deleting…" : "Delete"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Item>
  );
}
