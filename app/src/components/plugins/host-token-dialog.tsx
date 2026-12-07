import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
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
import type { App } from "@/lib/api/generated/model";
import { setHostTokenMutationOptions } from "@/lib/apps/mutations";
import { apiUrl } from "@/lib/embed/config";
import { failureSaid } from "@/lib/load-failure";

/**
 * An admin marks a server added by its address to be reached as the signed-in person, through the
 * app OpenBot is part of, or changes or takes away that mark (replaceApp with hostToken).
 *
 * For each person, OpenBot signs a short statement about them and swaps it at the host app's token
 * endpoint for a token to the server. The endpoint has to trust OpenBot's key for that, which is the
 * host's own setup: the dialog says where the key is published so the admin can check it first.
 *
 * Saving drops a key the server was reached with, because replaceApp keeps only what it is sent:
 * said before Save, never found out afterwards. Stopping leaves the server reached with nothing
 * until an admin gives it a key on its Access token row.
 */
export function HostTokenDialog({
  server,
  open,
  onOpenChange,
}: {
  server: App;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const [tokenEndpoint, setTokenEndpoint] = useState("");
  const [scope, setScope] = useState("");
  // What the server has, each time the dialog opens, so Cancel and a second open start over.
  useEffect(() => {
    if (!open) return;
    setTokenEndpoint(server.hostTokenEndpoint ?? "");
    setScope(server.hostTokenScope ?? "");
  }, [open, server.hostTokenEndpoint, server.hostTokenScope]);
  const save = useMutation({
    ...setHostTokenMutationOptions(queryClient),
    onSuccess: () => onOpenChange(false),
  });
  // A refusal from the last open is not this one's. The observer's reset is stable.
  const { reset } = save;
  useEffect(() => {
    if (open) reset();
  }, [open, reset]);
  const marked = server.hostTokenEndpoint !== null;
  const send = (hostToken: { tokenEndpoint: string; scope?: string } | null) =>
    save.mutate({
      id: server.id,
      title: server.title,
      url: server.address ?? "",
      hostToken,
    });

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Reach {server.title} as the person asking</DialogTitle>
          <DialogDescription>
            Each call carries a token the app OpenBot is part of issues for the
            person asking, from its token endpoint. That endpoint has to trust
            OpenBot's key, published at {jwksAddress()}.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="mt-4">
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="host-token-endpoint">
                Token endpoint
              </FieldLabel>
              <Input
                autoComplete="off"
                id="host-token-endpoint"
                onChange={(event) => setTokenEndpoint(event.target.value)}
                placeholder="https://auth.example.com/oauth/token"
                spellCheck={false}
                type="url"
                value={tokenEndpoint}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="host-token-scope">Scope</FieldLabel>
              <Input
                autoComplete="off"
                id="host-token-scope"
                onChange={(event) => setScope(event.target.value)}
                placeholder="Optional"
                spellCheck={false}
                value={scope}
              />
              <FieldDescription>
                Only if the token endpoint asks for one.
              </FieldDescription>
            </Field>
          </FieldGroup>
          {server.hasCredential ? (
            <p className="mt-4 text-muted-foreground text-sm">
              The access token saved for {server.title} is removed when you
              save.
            </p>
          ) : null}
          {save.error ? (
            <p className="mt-4 text-destructive text-sm" role="alert">
              {failureSaid(save.error)}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          {marked ? (
            <Button
              className="sm:mr-auto"
              disabled={save.isPending}
              onClick={() => send(null)}
              size="sm"
              variant="outline"
            >
              Stop reaching as the person
            </Button>
          ) : null}
          <Button onClick={() => onOpenChange(false)} size="sm" variant="ghost">
            Cancel
          </Button>
          <Button
            disabled={save.isPending || tokenEndpoint.trim() === ""}
            onClick={() =>
              send({
                tokenEndpoint: tokenEndpoint.trim(),
                ...(scope.trim() ? { scope: scope.trim() } : {}),
              })
            }
            size="sm"
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Where OpenBot publishes the key its statements about people are signed with. */
function jwksAddress(): string {
  return new URL(apiUrl("/.well-known/jwks.json"), window.location.href).href;
}
