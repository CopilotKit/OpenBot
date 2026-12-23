import { useForm } from "@tanstack/react-form";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import {
  PageCard,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import type { App } from "@/lib/api/generated/model";
import { setHostTokenMutationOptions } from "@/lib/apps/mutations";
import { appsQueryOptions } from "@/lib/apps/queries";
import { changedFields } from "@/lib/changed-fields";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { apiUrl } from "@/lib/embed/config";
import { submitForm } from "@/lib/form-submit";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { useManagePaths } from "@/lib/manage-paths";
import { hostTokenFormSchema } from "@/lib/plugins/form";
import { addressForOutside, usePublicAppAddress } from "@/lib/public-address";

/**
 * Admin → Apps → an app → Reach as the person asking: the token endpoint of the app OpenBot is part
 * of, which a server added by its address is reached through as the person asking (replaceApp with
 * hostToken). Set, changed, or stopped here.
 *
 * Its own screen, as a row with a chevron opens one (openbot-screen-layout), which gives the
 * refusals room and the setting an address.
 *
 * WHAT THE SERVER REFUSES IS SAID, NOT OFFERED. replaceApp keeps a key the server has when none is
 * sent, and refuses hostToken beside it, so a server with a key gets no form: it is removed and
 * added again with a token endpoint, which retires the key. Nor does one that signs each person in
 * itself, one marked with an Entra scope, or one from the catalogue or the directory.
 */
export function HostTokenPage({ pluginKey }: { pluginKey: string }) {
  const paths = useManagePaths();
  const plugins = useQuery(appsQueryOptions());
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions()).data;
  const publicAddress = usePublicAppAddress();
  const server = plugins.data?.find((row) => row.id === pluginKey);
  const back = {
    label: server?.title ?? "Connector",
    linkProps: paths.plugin(pluginKey),
  };
  const title = "Reach as the person asking";

  if (plugins.isPending) return <PageShell title={title}>{null}</PageShell>;
  if (!plugins.data)
    return (
      <PageShell backButton={back} title={title}>
        <p className="text-destructive text-sm" role="alert">
          {loadFailure(
            plugins.error,
            "Couldn't load your connectors. Try again in a moment.",
          )}
        </p>
      </PageShell>
    );

  const why = server
    ? notOffered(server, capabilities?.hostTokenApps === true)
    : null;
  return (
    <PageShell
      backButton={back}
      description="Each call carries a token the app OpenBot is part of issues for the person asking."
      learnMore={
        <p>
          OpenBot signs a short statement about the person and swaps it at the
          token endpoint for an access token. The endpoint has to trust
          OpenBot's key, published at {jwksAddress(publicAddress)}.
        </p>
      }
      title={title}
    >
      {!server ? (
        <p className="text-muted-foreground text-sm">
          There is no connector here with that name.
        </p>
      ) : why ? (
        <p className="text-muted-foreground text-sm" role="status">
          {why}
        </p>
      ) : (
        <HostTokenForm server={server} />
      )}
      {server?.hostTokenEndpoint ? <StopSection server={server} /> : null}
    </PageShell>
  );
}

/**
 * Why a server can't be marked, in the server's own terms, or null when it can. One already marked
 * can always be changed or stopped: replaceApp takes the mark away even where the deployment no
 * longer has the key.
 */
export function notOffered(server: App, deploymentCan: boolean): string | null {
  if (server.source !== "address")
    return `${server.title} uses its own sign-in setup. You can set a host token only for custom MCP connectors.`;
  if (server.entraScope)
    return `${server.title} is reached as the person through Microsoft Entra.`;
  if (server.hostTokenEndpoint) return null;
  if (!deploymentCan)
    return "This OpenBot can't reach connectors as the person asking: it needs embedded sign-in and OPENBOT_EMBED_HOST_TOKEN_KEY.";
  if (server.signIn)
    return `${server.title} signs each person in itself, so it can't also be reached through the app OpenBot is part of. Remove it and add it again with a token endpoint.`;
  if (server.hasCredential)
    return `${server.title} has an access token of its own, so it can't also be reached as the person. Remove it, which retires its token, and add it again with a token endpoint.`;
  return null;
}

function HostTokenForm({ server }: { server: App }) {
  const paths = useManagePaths();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const save = useMutation(setHostTokenMutationOptions(queryClient));
  /*
   * What the form opened with, taken once: a save sends only what the person changed from it
   * (changed-fields.ts). A part left alone is never sent from here, since another tab may have
   * changed it since; the save fills it in from the server as it is at the press.
   */
  const [opened] = useState(() => ({
    tokenEndpoint: server.hostTokenEndpoint ?? "",
    scope: server.hostTokenScope ?? "",
  }));
  const form = useForm({
    defaultValues: opened,
    validators: { onSubmit: hostTokenFormSchema },
    onSubmit: async ({ value }) => {
      const change = changedFields(opened, {
        tokenEndpoint: value.tokenEndpoint.trim(),
        scope: value.scope.trim(),
      });
      if (Object.keys(change).length > 0)
        await save.mutateAsync({ id: server.id, hostToken: change });
      await navigate(paths.plugin(server.id));
    },
  });

  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void submitForm(form);
      }}
    >
      <PageCard
        footer={
          <>
            <Button
              render={(props) => (
                <Link {...props} {...paths.plugin(server.id)} />
              )}
              variant="outline"
            >
              Cancel
            </Button>
            <form.Subscribe
              selector={(state) => [state.canSubmit, state.isSubmitting]}
            >
              {([canSubmit, isSubmitting]) => (
                <Button
                  disabled={!canSubmit || isSubmitting || save.isPending}
                  type="submit"
                >
                  {isSubmitting || save.isPending ? "Saving…" : "Save"}
                </Button>
              )}
            </form.Subscribe>
          </>
        }
      >
        <FieldGroup>
          <form.Field name="tokenEndpoint">
            {(field) => {
              const isInvalid =
                field.state.meta.isTouched && !field.state.meta.isValid;
              return (
                <Field data-invalid={isInvalid}>
                  <FieldLabel htmlFor={field.name}>Token endpoint</FieldLabel>
                  <FieldDescription>
                    The token endpoint of the app OpenBot is part of.
                  </FieldDescription>
                  <Input
                    aria-invalid={isInvalid}
                    autoComplete="off"
                    id={field.name}
                    inputMode="url"
                    name={field.name}
                    onBlur={field.handleBlur}
                    onChange={(event) => field.handleChange(event.target.value)}
                    placeholder="https://auth.example.com/oauth/token"
                    spellCheck={false}
                    type="url"
                    value={field.state.value}
                  />
                  {isInvalid ? (
                    <FieldError errors={field.state.meta.errors} />
                  ) : null}
                </Field>
              );
            }}
          </form.Field>
          <form.Field name="scope">
            {(field) => (
              <Field>
                <FieldLabel htmlFor={field.name}>
                  Scope{" "}
                  <span className="font-normal text-muted-foreground">
                    (optional)
                  </span>
                </FieldLabel>
                <FieldDescription>
                  Only if the token endpoint asks for one.
                </FieldDescription>
                <Input
                  autoComplete="off"
                  id={field.name}
                  name={field.name}
                  onBlur={field.handleBlur}
                  onChange={(event) => field.handleChange(event.target.value)}
                  spellCheck={false}
                  value={field.state.value}
                />
              </Field>
            )}
          </form.Field>
        </FieldGroup>
        {save.error ? (
          <p className="mt-5 text-destructive text-sm" role="alert">
            {failureSaid(save.error)}
          </p>
        ) : null}
      </PageCard>
    </form>
  );
}

/**
 * Stop reaching it as the person: hostToken null. Said beside the button rather than confirmed in a
 * dialog (openbot-screen-layout): the server is then reached with nothing until an admin gives it
 * an access token on its page.
 */
function StopSection({ server }: { server: App }) {
  const paths = useManagePaths();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const stop = useMutation(setHostTokenMutationOptions(queryClient));
  return (
    <PageSection title="Stop">
      <PageRows>
        <Item size="sm">
          <ItemContent>
            <ItemTitle>Stop reaching as the person</ItemTitle>
            <ItemDescription className="line-clamp-none">
              Bots then call {server.title} with nothing until an admin gives it
              an access token.
            </ItemDescription>
            {stop.error ? (
              <p className="text-destructive text-sm" role="alert">
                {failureSaid(stop.error)}
              </p>
            ) : null}
          </ItemContent>
          <ItemActions>
            <Button
              disabled={stop.isPending}
              onClick={() =>
                stop.mutate(
                  { id: server.id, hostToken: null },
                  { onSuccess: () => void navigate(paths.plugin(server.id)) },
                )
              }
              size="sm"
              variant="outline"
            >
              Stop
            </Button>
          </ItemActions>
        </Item>
      </PageRows>
    </PageSection>
  );
}

/**
 * Where OpenBot publishes the key its statements about people are signed with, as another app's
 * token endpoint reaches it: on this OpenBot's own web address, never OpenBot Desktop's on this
 * computer.
 */
function jwksAddress(publicAddress: string | null): string {
  return addressForOutside(apiUrl("/.well-known/jwks.json"), publicAddress);
}
