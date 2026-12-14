import { IconUsersGroup } from "@/components/icons";
import { useForm } from "@tanstack/react-form";
import { useInfiniteQuery, useMutation } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { TeamPage } from "@/components/edition/for-a-team";
import { PageCard, PageEmpty, PageShell } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  NO_PARENT,
  type TeamFormValues,
  teamFormSchema,
  teamInputFrom,
} from "@/lib/teams/form";
import { createTeamMutationOptions } from "@/lib/teams/mutations";
import { teamPickerPagesQueryOptions } from "@/lib/teams/queries";
import { queryClient } from "@/query-client";
import { TeamCombobox, useNoParentToChoose } from "./team-combobox";
import {
  backToTeams,
  type TeamPaths,
  type TeamsShell,
  teamPaths,
} from "./team-paths";
import { submitForm } from "@/lib/form-submit";
import { failureSaid } from "@/lib/load-failure";

const DESCRIPTION = "Name the team. You add its people on the next screen.";

/**
 * Creating a team, on a screen of its own reached from the list's New team. On success the person
 * lands on the new team's page, where its people are added.
 */
function NewTeam({ paths }: { paths: TeamPaths }) {
  const back = backToTeams(paths);
  const navigate = useNavigate();
  // The first short page of teams: the server's verdict on creating one, and whether one may be a
  // parent. The parent picker searches the rest; nothing reads every team.
  const first = useInfiniteQuery(teamPickerPagesQueryOptions()).data?.pages[0];
  const createTeam = useMutation(createTeamMutationOptions(queryClient));
  const offerParent = useNoParentToChoose() === false;
  const defaultValues: TeamFormValues = {
    name: "",
    description: "",
    parentTeamId: NO_PARENT,
  };
  const form = useForm({
    defaultValues,
    validators: { onSubmit: teamFormSchema },
    onSubmit: async ({ value }) => {
      const team = await createTeam.mutateAsync(teamInputFrom(value));
      await navigate(paths.team(team.id));
    },
  });

  // Reached by its address by somebody the server would refuse: say so before they fill it in.
  if (first && !first.canCreate) {
    return (
      <PageShell backButton={back} title="New team">
        <PageEmpty
          icon={IconUsersGroup}
          title="Only an admin can create a team"
        >
          Ask an admin of your organization to create it.
        </PageEmpty>
      </PageShell>
    );
  }

  return (
    <PageShell backButton={back} description={DESCRIPTION} title="New team">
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
                render={(props) => <Link {...props} {...paths.list()} />}
                variant="outline"
              >
                Cancel
              </Button>
              <Button disabled={createTeam.isPending} type="submit">
                {createTeam.isPending ? "Creating…" : "Create team"}
              </Button>
            </>
          }
        >
          <FieldGroup>
            <form.Field name="name">
              {(field) => {
                const isInvalid =
                  field.state.meta.isTouched && !field.state.meta.isValid;
                return (
                  <Field data-invalid={isInvalid}>
                    <FieldLabel htmlFor={field.name}>Name</FieldLabel>
                    <Input
                      aria-invalid={isInvalid}
                      autoComplete="off"
                      id={field.name}
                      maxLength={100}
                      name={field.name}
                      onBlur={field.handleBlur}
                      onChange={(event) =>
                        field.handleChange(event.target.value)
                      }
                      placeholder="Sales"
                      value={field.state.value}
                    />
                    {isInvalid ? (
                      <FieldError errors={field.state.meta.errors} />
                    ) : null}
                  </Field>
                );
              }}
            </form.Field>
            <form.Field name="description">
              {(field) => {
                const isInvalid =
                  field.state.meta.isTouched && !field.state.meta.isValid;
                return (
                  <Field data-invalid={isInvalid}>
                    <FieldLabel htmlFor={field.name}>Description</FieldLabel>
                    <FieldDescription>
                      Say what the team is for. You can leave this empty.
                    </FieldDescription>
                    <Textarea
                      aria-invalid={isInvalid}
                      className="min-h-20"
                      id={field.name}
                      maxLength={500}
                      name={field.name}
                      onBlur={field.handleBlur}
                      onChange={(event) =>
                        field.handleChange(event.target.value)
                      }
                      value={field.state.value}
                    />
                    {isInvalid ? (
                      <FieldError errors={field.state.meta.errors} />
                    ) : null}
                  </Field>
                );
              }}
            </form.Field>
            {/* Offered once there is a team to put this one under. */}
            {offerParent ? (
              <form.Field name="parentTeamId">
                {(field) => (
                  <Field>
                    <FieldLabel htmlFor={field.name}>Parent team</FieldLabel>
                    <FieldDescription>
                      People in this team can also use everything the parent
                      team is given.
                    </FieldDescription>
                    <TeamCombobox
                      className="w-full"
                      id={field.name}
                      none="None"
                      onChange={(team) =>
                        field.handleChange(team?.id ?? NO_PARENT)
                      }
                      parents
                      value={
                        field.state.value === NO_PARENT
                          ? null
                          : field.state.value
                      }
                    />
                  </Field>
                )}
              </form.Field>
            ) : null}
          </FieldGroup>
          {createTeam.error ? (
            <p className="mt-5 text-destructive text-sm" role="alert">
              {failureSaid(createTeam.error)}
            </p>
          ) : null}
        </PageCard>
      </form>
    </PageShell>
  );
}

/**
 * The personal edition shows this page's title, and that it applies to a team. `shell` is the frame
 * it is drawn in, so Cancel, the back button and the new team's page stay in it.
 */
export function NewTeamPage({
  shell = "settings",
}: {
  shell?: TeamsShell;
} = {}) {
  const paths = teamPaths(shell);
  return (
    <TeamPage
      backButton={backToTeams(paths)}
      description={DESCRIPTION}
      title="New team"
    >
      <NewTeam paths={paths} />
    </TeamPage>
  );
}
