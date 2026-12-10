import { useQueries, useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { useSignOut } from "@/components/app-sidebar/use-sign-out";
import { IconBuilding, IconChevronRight } from "@/components/icons";
import { useSwitchOrganization } from "@/components/organizations/use-switch-organization";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { personalAiConnectionInQueryOptions } from "@/lib/ai-connection/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { useOrganizationChoices } from "@/lib/organizations/queries";

/**
 * THE WAY OUT THAT ISN'T A SKIP. Somebody in more than one organization may be here because the
 * one they are working in has no AI, while another of theirs has one for everyone: they can work
 * there instead, by the same switch as the account menu's. And anybody can sign out. Both sit with
 * the words, under the sentence, as Welcome's one setting does.
 *
 * ONLY AN ORGANIZATION WITH AN AI FOR EVERYONE IS OFFERED, by what the server says of each at its
 * own address. Offering every other one sent people round between organizations that all had no
 * AI, held at this step in each (reported on 1.2.0-rc.2). The list waits for every answer, so it
 * is drawn once and never grows row by row; one that can't be read is left out.
 */
export function AiWayOut() {
  const headingId = useId();
  const choices = useOrganizationChoices();
  const switching = useSwitchOrganization();
  const signOut = useSignOut();
  const email = useQuery(currentUserQueryOptions()).data?.email;
  const elsewhere =
    choices?.organizations.filter((one) => one.id !== choices.currentId) ?? [];
  const answers = useQueries({
    queries: elsewhere.map((one) => personalAiConnectionInQueryOptions(one.id)),
  });
  const others = answers.some((answer) => answer.isPending)
    ? []
    : elsewhere.filter(
        (_, at) => answers[at]?.data?.organization.ready === true,
      );
  return (
    <section
      aria-label="Other ways on"
      className="flex flex-col gap-3 text-left"
    >
      {others.length > 0 ? (
        <>
          <div className="flex flex-col gap-1">
            <h2 className="text-lg font-semibold text-pretty" id={headingId}>
              Or work in another organization
            </h2>
            <p className="text-pretty text-muted-foreground">
              Bots can use the AI set up for everyone there.
            </p>
          </div>
          <fieldset
            aria-labelledby={headingId}
            className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0"
          >
            {others.map((organization) => (
              <Item
                className="text-left"
                key={organization.id}
                render={
                  <button
                    disabled={switching.pending}
                    onClick={() => switching.run(organization.id)}
                    type="button"
                  />
                }
                size="sm"
                variant="outline"
              >
                <ItemMedia variant="icon">
                  <IconBuilding />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle className="[overflow-wrap:anywhere]">
                    {organization.name}
                  </ItemTitle>
                </ItemContent>
                <ItemActions>
                  <IconChevronRight className="size-4 text-muted-foreground" />
                </ItemActions>
              </Item>
            ))}
          </fieldset>
        </>
      ) : null}
      <div className="flex min-w-0 items-center justify-between gap-3 text-sm text-muted-foreground">
        <span className="min-w-0 truncate">
          {email ? `Signed in as ${email}` : null}
        </span>
        <Button
          className="-me-2.5 shrink-0"
          disabled={signOut.pending}
          onClick={signOut.run}
          size="sm"
          type="button"
          variant="ghost"
        >
          {signOut.pending ? "Signing out…" : "Sign out"}
        </Button>
      </div>
    </section>
  );
}
