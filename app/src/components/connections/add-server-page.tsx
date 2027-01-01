import { useForm } from "@tanstack/react-form";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { IconPlug } from "@/components/icons";
import { PageCard, PageRows, PageShell } from "@/components/layout/page-shell";
import { RefusalSaid } from "@/components/plugins/refusal-said";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
  FieldTitle,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import type { AppVisibility } from "@/lib/api/generated/model";
import {
  type AddedServerAudience,
  AUDIENCE_MEANS,
  addedServerVisibility,
  audienceLabel,
} from "@/lib/apps/added-server";
import {
  type AddServerByUrlOutcome,
  addServerByUrlMutationOptions,
  setAppVisibilityMutationOptions,
  setHostTokenMutationOptions,
} from "@/lib/apps/mutations";
import { sendWhenLoaded } from "@/lib/audience";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { desktopShell } from "@/lib/desktop/shell";
import { embedConfig } from "@/lib/embed/config";
import { useAppsOpen } from "@/lib/enterprise/apps-open";
import { setEnterpriseSettingMutationOptions } from "@/lib/enterprise/mutations";
import { enterpriseOverviewQueryOptions } from "@/lib/enterprise/queries";
import { submitForm } from "@/lib/form-submit";
import { type Failure, failureOf, failureSaid } from "@/lib/load-failure";
import { type AdminName, withAdmins } from "@/lib/organizations/admin-names";
import {
  useCurrentOrganizationInWords,
  useOrganizationAdmins,
} from "@/lib/organizations/queries";
import { useConsentTab } from "@/lib/plugins/consent-tab";
import {
  type AddServerFormValues,
  addServerFormSchema,
} from "@/lib/plugins/form";
import { connectAccountMutationOptions } from "@/lib/plugins/mutations";
import { useRedesignDrawn } from "@/lib/redesign-drawn";
import { queryClient } from "@/query-client";

type Refusal = Extract<AddServerByUrlOutcome, { added: false }>;

/**
 * Connections, Add custom MCP connector: an MCP server OpenBot doesn't list, added by its address.
 *
 * Its own screen rather than a dialog over the tiles, because it takes a name, an address and, for
 * some servers, a key (the layout skill's Procedure 5). The server decides the rest. OpenBot asks it
 * how it is reached: one that signs people in sends this person straight to its sign-in page, and
 * one that needs nothing opens on its tools. A refusal it can offer a step for (a key, an admin's
 * approval) is drawn under the form with that step beside it.
 *
 * `from` is the list it was opened from: Connections, or Admin's Apps page, which offers the same
 * form so an admin finds it where the apps are set up. Back, Cancel and a server added with nothing
 * more to do go to that list, and a server's own page is that list's page for it.
 *
 * `reconnect` is a moved app's id, when the list of apps to reconnect after a move opened the form
 * for a server the person had added by its address on their computer: its name (`title`) is filled
 * in, and Back, Cancel and a server added with nothing more to do go back to that list. The move
 * doesn't bring the address or the key, so those are the admin's to type. An app an import named by
 * its address brings it (`url`), filled in as well, so only the key is left to type.
 */
export function AddServerPage({
  from = "connections",
  title = "",
  url = "",
  reconnect,
}: {
  from?: "connections" | "admin";
  title?: string;
  url?: string;
  reconnect?: string;
} = {}) {
  const navigate = useNavigate();
  const admin = from === "admin";
  const back = reconnect
    ? {
        label: "Connectors to reconnect",
        linkProps: { to: "/reconnect" as const },
      }
    : admin
      ? { label: "Connectors", linkProps: { to: "/admin/plugins" as const } }
      : { label: "Connectors", linkProps: { to: "/connections" as const } };
  /** A server's own page, under the list this form was opened from. */
  const openServer = (key: string) =>
    admin
      ? navigate({ to: "/admin/plugins/$key", params: { key } })
      : navigate({ to: "/connections/$key", params: { key } });
  /**
   * Added with nothing more to do: Connections opens it, Admin goes back to Apps, where it's listed,
   * and the list of apps to reconnect takes the person back to it, where it reads done.
   */
  const added = (key: string) =>
    reconnect
      ? navigate({ to: "/reconnect" })
      : admin
        ? navigate({ to: "/admin/plugins" })
        : openServer(key);
  const meQuery = useQuery(currentUserQueryOptions());
  const me = meQuery.data;
  const capabilitiesQuery = useQuery(deploymentCapabilitiesQueryOptions());
  const capabilities = capabilitiesQuery.data;
  const personal = capabilities?.edition === "personal";
  /*
   * What decides who it's for, the edition and the person's role, not read yet: Add waits for them
   * (lib/audience.ts). One that failed to load no longer holds it; just them is sent then.
   */
  const loading = capabilitiesQuery.isPending || meQuery.isPending;
  /*
   * Locked down, only an admin adds a server; with apps open (the organization's switch) anybody
   * does. Its key is always an admin's to give: a key typed here would be every Bot's, so a
   * member's would become everybody's. Personal: the one person. Read as allowed until the role and
   * the switch are known, so the form doesn't flash away; the server refuses anybody else whatever
   * is drawn.
   */
  const open = useAppsOpen();
  const mayGiveKey = personal || isOrganizationAdmin(me?.role);
  const mayAdd = mayGiveKey || me === undefined || open !== false;
  /*
   * WHO IT IS FOR, asked in the team edition: just the person adding it, or everyone in the
   * organization. Just me unless they choose otherwise, and only an admin is offered everyone, as
   * only an admin publishes a connector to the whole organization in Claude, ChatGPT, Cursor and
   * Gemini Enterprise. A member is told it's just for them, with no choice drawn. The personal
   * edition has one person: nothing is asked and nothing is sent. Anywhere else it is always sent,
   * never left for the server to read as everyone (lib/audience.ts).
   */
  const offersEveryone = !personal && isOrganizationAdmin(me?.role);
  const [audience, setAudience] = useState<AddedServerAudience>("private");
  // Said as "Everyone in …", so the organization as a sentence says it, never the label "Personal".
  const organizationName = useCurrentOrganizationInWords();
  const visibility: AppVisibility | undefined = addedServerVisibility({
    personal,
    offersEveryone,
    chosen: audience,
  });
  const setVisibility = useMutation(
    setAppVisibilityMutationOptions(queryClient),
  );
  /*
   * Reached as the person asking, through the app OpenBot is part of: an admin's, where the
   * deployment can (`hostTokenApps`). Added at an id of its own (replaceApp), which doesn't ask the
   * server how it is reached, since it answers only with a person's token.
   */
  const mayMarkHostToken =
    !personal &&
    isOrganizationAdmin(me?.role) &&
    capabilities?.hostTokenApps === true;
  const addAsPerson = useMutation(setHostTokenMutationOptions(queryClient));
  const add = useMutation(addServerByUrlMutationOptions(queryClient));
  // The sign-in comes back to the server's page under the same list.
  const connect = useMutation(
    connectAccountMutationOptions(admin ? "admin" : "settings"),
  );
  // Embedded in another app's page, the sign-in opens in a tab of its own (lib/plugins/consent-tab.ts).
  const consent = useConsentTab();
  const approve = useMutation(setEnterpriseSettingMutationOptions(queryClient));
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [signingIn, setSigningIn] = useState<string | null>(null);
  /*
   * THE NEW DESIGN ASKS IN TWO STEPS: the fields, then Review, which shows what will be added and
   * adds it; nothing is sent before Add. A refusal that needs a key the person may give goes back to
   * the fields, where the key is.
   */
  const drawn = useRedesignDrawn();
  const [reviewing, setReviewing] = useState(false);
  /*
   * WHO A MEMBER GOES TO, where this page tells them only an admin can take the step: adding a
   * server while apps are locked down, or giving the key a server needs. Read only then, and never
   * for an admin, who is never told to ask one.
   */
  const admins = useOrganizationAdmins(
    !personal &&
      me != null &&
      !isOrganizationAdmin(me.role) &&
      (!mayAdd || refusal?.code === "needs-key"),
  );

  async function signIn(serverId: string, title: string) {
    setSigningIn(title);
    let start: Awaited<ReturnType<typeof connect.mutateAsync>>;
    try {
      start = await connect.mutateAsync(serverId);
    } catch (thrown) {
      consent.drop();
      setSigningIn(null);
      // Added, and the sign-in could not start: its page says so and offers Connect again.
      setRefusal({
        added: false,
        error: failureOf(thrown, "Couldn't connect that account."),
        serverId,
      });
      return;
    }
    if (!start || !("authorizationUrl" in start)) {
      consent.drop();
      await openServer(serverId);
      return;
    }
    /*
     * OpenBot Desktop opens the sign-in in the person's own browser and stays where it is, so it
     * waits on the server's page; the sign-in hands the person back to it when they are done.
     */
    if (desktopShell()) {
      await openServer(serverId);
    }
    /*
     * Embedded in another app's page, the sign-in opens in the tab claimed on the press, and this
     * page goes on to the server's page, where the connection shows once the person is back
     * (lib/plugins/consent-tab.ts).
     */
    consent.go(start.authorizationUrl);
    if (embedConfig()) await openServer(serverId);
  }

  async function submit(value: AddServerFormValues) {
    setRefusal(null);
    const hostTokenEndpoint = mayMarkHostToken
      ? value.hostTokenEndpoint.trim()
      : "";
    if (hostTokenEndpoint) {
      consent.drop();
      let server: Awaited<ReturnType<typeof addAsPerson.mutateAsync>>;
      try {
        server = await addAsPerson.mutateAsync({
          title: value.title.trim(),
          url: value.url.trim(),
          hostToken: { tokenEndpoint: hostTokenEndpoint },
          ...(visibility ? { visibility } : {}),
        });
      } catch (thrown) {
        setRefusal({
          added: false,
          error: failureOf(thrown, "Couldn't add that server. Try again."),
        });
        return;
      }
      /*
       * Who it is for goes in the replaceApp that adds it, so Just me is never everyone's in
       * between. Only a server older than that answers it everyone's after Just me: there it is
       * made the admin's with a second request, as before.
       */
      if (visibility === "private" && server.visibility !== "private") {
        try {
          await setVisibility.mutateAsync({
            serverId: server.id,
            visibility: "private",
          });
        } catch (thrown) {
          setRefusal({
            added: false,
            error: failureOf(
              thrown,
              "Couldn't change who it's for. Try again.",
            ),
            serverId: server.id,
          });
          return;
        }
      }
      await added(server.id);
      return;
    }
    const token = mayGiveKey ? value.token.trim() : "";
    const tokenHeader = token ? value.tokenHeader.trim() : "";
    const outcome = await add.mutateAsync({
      title: value.title.trim(),
      url: value.url.trim(),
      ...(token ? { token } : {}),
      ...(tokenHeader ? { tokenHeader } : {}),
      ...(visibility ? { visibility } : {}),
    });
    if (!outcome.added) {
      consent.drop();
      setRefusal(outcome);
      return;
    }
    if (outcome.signIn) {
      await signIn(outcome.server.id, outcome.server.title);
      return;
    }
    consent.drop();
    await added(outcome.server.id);
  }

  const defaultValues: AddServerFormValues = {
    title,
    url,
    token: "",
    tokenHeader: "",
    hostTokenEndpoint: "",
  };
  const form = useForm({
    defaultValues,
    validators: { onSubmit: addServerFormSchema },
    onSubmit: ({ value }) => submit(value),
  });

  /** The admin's own step for a refused address: put it on the allowlist, then add it. */
  async function approveAndAdd() {
    // Claimed on the press, as the sign-in may come after approving and adding; let go once settled.
    consent.claim();
    try {
      const values = form.state.values;
      const overview = await queryClient.fetchQuery(
        enterpriseOverviewQueryOptions(),
      );
      const allowlist = overview.settings.mcpAllowlist;
      await approve.mutateAsync({
        key: "mcpAllowlist",
        value: {
          ...allowlist,
          servers: [...allowlist.servers, values.url.trim()],
        },
        /*
         * Only this address, put on the list as the server holds it now: the list as read here,
         * sent back whole, took off an app another admin approved meanwhile.
         */
        change: { add: [values.url.trim()] },
      });
      await submit(values);
    } finally {
      consent.drop();
    }
  }

  const busy =
    add.isPending ||
    connect.isPending ||
    approve.isPending ||
    addAsPerson.isPending ||
    setVisibility.isPending;

  if (!mayAdd)
    return (
      <PageShell backButton={back} title="Add custom MCP connector">
        <PageCard>
          <p className="text-sm" data-testid="add-server-admin-only">
            {withAdmins(
              "Only an admin can add a custom MCP connector.",
              admins,
            )}
          </p>
        </PageCard>
      </PageShell>
    );

  const showReview =
    drawn && reviewing && !(refusal?.code === "needs-key" && mayGiveKey);
  /** Review: on to the step that adds it, once the fields say what to add. Nothing is sent yet. */
  function review() {
    if (!addServerFormSchema.safeParse(form.state.values).success) {
      // Invalid: the same check Add makes marks each field and says what is missing, and sends nothing.
      void form.handleSubmit();
      return;
    }
    setRefusal(null);
    setReviewing(true);
  }
  const audienceWords = audienceLabel(
    offersEveryone ? audience : "private",
    organizationName,
  );
  const drawnFooter = showReview ? (
    <>
      <Button onClick={() => setReviewing(false)} type="button" variant="ghost">
        Back
      </Button>
      <form.Subscribe selector={(state) => state.isSubmitting}>
        {(isSubmitting) => (
          <Button
            {...sendWhenLoaded(loading, isSubmitting || busy || !!signingIn)}
            type="submit"
          >
            {signingIn
              ? "Opening sign-in…"
              : isSubmitting || add.isPending
                ? "Adding…"
                : "Add connector"}
          </Button>
        )}
      </form.Subscribe>
    </>
  ) : (
    <>
      <Button
        render={(props) => <Link {...props} {...back.linkProps} />}
        variant="ghost"
      >
        Cancel
      </Button>
      <Button disabled={loading} onClick={review} type="button">
        Review
      </Button>
    </>
  );

  return (
    <PageShell
      backButton={back}
      description={
        reconnect && title && url
          ? `Add ${title} at the address it had before, and its key if it needs one.`
          : reconnect && title
            ? `${title} was added by its address in OpenBot on your computer. Add it here with the same address, and its key if it needs one.`
            : "Enter the address of an MCP server to add it as a connector. If the server asks you to sign in, you'll go to its sign-in page next."
      }
      title="Add custom MCP connector"
    >
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          // Enter in a field submits without the button, so the wait is kept here too.
          if (loading) return;
          // In the new design Enter on the fields is Review's press; only Review's step adds.
          if (drawn && !showReview) {
            review();
            return;
          }
          // Claimed on the press, as the sign-in may come after adding it; let go once it settles.
          consent.claim();
          void submitForm(form).finally(() => consent.drop());
        }}
      >
        <PageCard
          footer={
            drawn ? (
              drawnFooter
            ) : (
              <>
                <Button
                  render={(props) => <Link {...props} {...back.linkProps} />}
                  variant="outline"
                >
                  Cancel
                </Button>
                <form.Subscribe
                  selector={(state) => [state.canSubmit, state.isSubmitting]}
                >
                  {([canSubmit, isSubmitting]) => (
                    <Button
                      {...sendWhenLoaded(
                        loading,
                        !canSubmit || isSubmitting || busy || !!signingIn,
                      )}
                      type="submit"
                    >
                      {signingIn
                        ? "Opening sign-in…"
                        : isSubmitting || add.isPending
                          ? "Adding…"
                          : "Add custom MCP connector"}
                    </Button>
                  )}
                </form.Subscribe>
              </>
            )
          }
        >
          {showReview ? (
            <AddServerReview
              access={
                mayMarkHostToken && form.state.values.hostTokenEndpoint.trim()
                  ? "As the person asking"
                  : mayGiveKey && form.state.values.token.trim()
                    ? "With the key you gave"
                    : "Each person signs in if the server asks"
              }
              address={form.state.values.url.trim()}
              audience={audienceWords}
              name={form.state.values.title.trim()}
            />
          ) : (
            <FieldGroup>
              <form.Field name="title">
                {(field) => {
                  const isInvalid =
                    field.state.meta.isTouched && !field.state.meta.isValid;
                  return (
                    <Field data-invalid={isInvalid}>
                      <FieldLabel htmlFor={field.name}>Name</FieldLabel>
                      <FieldDescription>
                        What you and your Bots call it.
                      </FieldDescription>
                      <Input
                        aria-invalid={isInvalid}
                        autoComplete="off"
                        id={field.name}
                        name={field.name}
                        onBlur={field.handleBlur}
                        onChange={(event) =>
                          field.handleChange(event.target.value)
                        }
                        placeholder="Figma"
                        value={field.state.value}
                      />
                      {isInvalid ? (
                        <FieldError errors={field.state.meta.errors} />
                      ) : null}
                    </Field>
                  );
                }}
              </form.Field>
              <form.Field name="url">
                {(field) => {
                  const isInvalid =
                    field.state.meta.isTouched && !field.state.meta.isValid;
                  return (
                    <Field data-invalid={isInvalid}>
                      <FieldLabel htmlFor={field.name}>
                        Server address
                      </FieldLabel>
                      <FieldDescription>
                        The MCP server's URL, from its documentation. It usually
                        ends in /mcp.
                      </FieldDescription>
                      <Input
                        aria-invalid={isInvalid}
                        autoComplete="off"
                        id={field.name}
                        inputMode="url"
                        name={field.name}
                        onBlur={field.handleBlur}
                        onChange={(event) =>
                          field.handleChange(event.target.value)
                        }
                        placeholder="https://mcp.figma.com/mcp"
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
              {personal ||
              capabilities === undefined ||
              me === undefined ? null : offersEveryone && drawn ? (
                <Field>
                  <FieldLabel htmlFor="add-server-audience">
                    Who it's for
                  </FieldLabel>
                  <Select
                    items={{
                      private: audienceLabel("private", organizationName),
                      public: audienceLabel("public", organizationName),
                    }}
                    onValueChange={(next) =>
                      setAudience(next === "public" ? "public" : "private")
                    }
                    value={audience}
                  >
                    <SelectTrigger className="w-full" id="add-server-audience">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {(["private", "public"] as const).map((choice) => (
                          <SelectItem key={choice} value={choice}>
                            {audienceLabel(choice, organizationName)}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                  <FieldDescription>
                    {AUDIENCE_MEANS[audience]}
                  </FieldDescription>
                </Field>
              ) : offersEveryone ? (
                <FieldSet>
                  {/* Sized as the form's other labels (Label: 12px, medium, one line). */}
                  <FieldLegend
                    className="leading-none data-[variant=label]:text-xs"
                    variant="label"
                  >
                    Who it's for
                  </FieldLegend>
                  <RadioGroup
                    aria-label="Who it's for"
                    className="grid grid-cols-1 gap-2 sm:grid-cols-2"
                    onValueChange={(next) =>
                      setAudience(next === "public" ? "public" : "private")
                    }
                    value={audience}
                  >
                    {(["private", "public"] as const).map((choice) => (
                      <FieldLabel
                        htmlFor={`add-server-audience-${choice}`}
                        key={choice}
                      >
                        <Field orientation="horizontal">
                          <RadioGroupItem
                            id={`add-server-audience-${choice}`}
                            value={choice}
                          />
                          <FieldContent>
                            <FieldTitle>
                              {audienceLabel(choice, organizationName)}
                            </FieldTitle>
                            <FieldDescription>
                              {AUDIENCE_MEANS[choice]}
                            </FieldDescription>
                          </FieldContent>
                        </Field>
                      </FieldLabel>
                    ))}
                  </RadioGroup>
                </FieldSet>
              ) : (
                <p
                  className="text-muted-foreground text-sm"
                  data-testid="add-server-just-you"
                >
                  It's added just for you. Only you and your Bots can use it.
                </p>
              )}
              {mayMarkHostToken ? (
                <form.Field name="hostTokenEndpoint">
                  {(field) => {
                    const isInvalid =
                      field.state.meta.isTouched && !field.state.meta.isValid;
                    return (
                      <Field data-invalid={isInvalid}>
                        <FieldLabel htmlFor={field.name}>
                          Token endpoint{" "}
                          <span className="font-normal text-muted-foreground">
                            (optional)
                          </span>
                        </FieldLabel>
                        <FieldDescription>
                          To reach the server as the person asking, with a token
                          the app OpenBot is part of issues for them. Leave it
                          empty otherwise.
                        </FieldDescription>
                        <Input
                          aria-invalid={isInvalid}
                          autoComplete="off"
                          id={field.name}
                          inputMode="url"
                          name={field.name}
                          onBlur={field.handleBlur}
                          onChange={(event) =>
                            field.handleChange(event.target.value)
                          }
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
              ) : null}
              {/* A server reached as the person asking takes no key: the person's token is its key. */}
              <form.Subscribe
                selector={(state) =>
                  mayMarkHostToken && !!state.values.hostTokenEndpoint.trim()
                }
              >
                {(asPerson) =>
                  asPerson ? null : (
                    <>
                      {mayGiveKey ? (
                        <form.Field name="token">
                          {(field) => (
                            <Field>
                              <FieldLabel htmlFor={field.name}>
                                Key{" "}
                                <span className="font-normal text-muted-foreground">
                                  (optional)
                                </span>
                              </FieldLabel>
                              <FieldDescription>
                                Only if the server gave you a key or token.
                                Leave it empty for a server you sign in to.
                              </FieldDescription>
                              <Input
                                autoComplete="off"
                                id={field.name}
                                name={field.name}
                                onBlur={field.handleBlur}
                                onChange={(event) =>
                                  field.handleChange(event.target.value)
                                }
                                type="password"
                                value={field.state.value}
                              />
                            </Field>
                          )}
                        </form.Field>
                      ) : null}
                      {mayGiveKey ? (
                        // Asked only once there is a key to send. Most servers read it as Authorization: Bearer.
                        <form.Subscribe
                          selector={(state) => !!state.values.token.trim()}
                        >
                          {(hasKey) =>
                            hasKey ? (
                              <form.Field name="tokenHeader">
                                {(field) => {
                                  const isInvalid =
                                    field.state.meta.isTouched &&
                                    !field.state.meta.isValid;
                                  return (
                                    <Field data-invalid={isInvalid}>
                                      <FieldLabel htmlFor={field.name}>
                                        Key header{" "}
                                        <span className="font-normal text-muted-foreground">
                                          (optional)
                                        </span>
                                      </FieldLabel>
                                      <FieldDescription>
                                        Leave it empty to send the key as
                                        Authorization: Bearer. Set it when the
                                        server reads its key from its own
                                        header, such as x-api-key.
                                      </FieldDescription>
                                      <Input
                                        aria-invalid={isInvalid}
                                        autoCapitalize="off"
                                        autoComplete="off"
                                        id={field.name}
                                        name={field.name}
                                        onBlur={field.handleBlur}
                                        onChange={(event) =>
                                          field.handleChange(event.target.value)
                                        }
                                        placeholder="x-api-key"
                                        spellCheck={false}
                                        value={field.state.value}
                                      />
                                      {isInvalid ? (
                                        <FieldError
                                          errors={field.state.meta.errors}
                                        />
                                      ) : null}
                                    </Field>
                                  );
                                }}
                              </form.Field>
                            ) : null
                          }
                        </form.Subscribe>
                      ) : null}
                    </>
                  )
                }
              </form.Subscribe>
              {drawn ? (
                <FieldDescription data-slot="add-server-hint">
                  You choose Bot access separately.
                </FieldDescription>
              ) : null}
            </FieldGroup>
          )}

          {refusal ? (
            <RefusalNotice
              admin={admin}
              admins={admins}
              busy={busy}
              mayGiveKey={mayGiveKey}
              onApprove={() => void approveAndAdd()}
              refusal={refusal}
            />
          ) : null}
          {approve.error ? (
            <p className="mt-5 text-page-danger text-sm" role="alert">
              {failureSaid(approve.error)}
            </p>
          ) : null}
          {signingIn && desktopShell() ? (
            <p className="mt-5 text-muted-foreground text-sm" role="status">
              Finish signing in to {signingIn} in your browser.
            </p>
          ) : null}
        </PageCard>
      </form>
    </PageShell>
  );
}

/** The new design's Review step: what will be added, for whom, and how Bots reach it. */
function AddServerReview({
  name,
  address,
  audience,
  access,
}: {
  name: string;
  address: string;
  audience: string;
  access: string;
}) {
  return (
    <div data-testid="add-server-review">
      <PageRows className="mt-0">
        <Item size="sm">
          <ItemMedia variant="icon">
            <IconPlug />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>{name}</ItemTitle>
            <ItemDescription className="break-all">{address}</ItemDescription>
          </ItemContent>
        </Item>
        <Separator />
        <Item size="sm">
          <ItemContent>
            <ItemTitle>Who it's for</ItemTitle>
            <ItemDescription>{audience}</ItemDescription>
          </ItemContent>
        </Item>
        <Separator />
        <Item size="sm">
          <ItemContent>
            <ItemTitle>Access</ItemTitle>
            <ItemDescription>{access}</ItemDescription>
          </ItemContent>
        </Item>
      </PageRows>
    </div>
  );
}

/** Why the server wasn't added, and the one step that would let it be, where there is one. */
function RefusalNotice({
  refusal,
  admin,
  admins,
  mayGiveKey,
  busy,
  onApprove,
}: {
  refusal: Refusal;
  /** Opened from Admin's Apps page, so "Open it" opens the server's page there. */
  admin: boolean;
  /** Who a member asks, named after a sentence telling them to (`withAdmins`). */
  admins: readonly AdminName[];
  mayGiveKey: boolean;
  busy: boolean;
  onApprove: () => void;
}) {
  const sentence: Failure =
    refusal.code === "needs-key" && !mayGiveKey
      ? {
          message: withAdmins(
            "This server needs a key, and only an admin can add one. Ask an admin to add it.",
            admins,
          ),
        }
      : refusal.error;
  return (
    <div
      className="mt-5 flex flex-col items-start gap-3"
      data-testid="add-server-refusal"
    >
      <p className="break-words text-page-danger text-sm" role="alert">
        {/* The server's own refusal names the admins too, where it says the step is theirs. */}
        <RefusalSaid error={sentence} />
      </p>
      {refusal.code === "not-approved" && mayGiveKey ? (
        <Button
          disabled={busy}
          onClick={onApprove}
          size="sm"
          type="button"
          variant="outline"
        >
          Approve and add
        </Button>
      ) : refusal.serverId ? (
        <Button
          render={(props) => (
            <Link
              {...props}
              params={{ key: refusal.serverId ?? "" }}
              to={admin ? "/admin/plugins/$key" : "/connections/$key"}
            />
          )}
          size="sm"
          variant="outline"
        >
          Open it
        </Button>
      ) : null}
    </div>
  );
}
