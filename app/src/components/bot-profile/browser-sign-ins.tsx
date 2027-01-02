import { formatDate } from "@openbot/shared/time-text";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { IconWorld } from "@/components/icons";
import { ConfirmDialog } from "@/components/layout/confirm-dialog";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { toast } from "@/components/ui/toast";
import { signOutOfBotBrowserSiteMutationOptions } from "@/lib/bot-browser/mutations";
import { botBrowserSignInsQueryOptions } from "@/lib/bot-browser/queries";
import { useOffersBotBrowserSignIns } from "@/lib/deployment/queries";
import { FailureNotice } from "@/lib/load-failure";
import { NotReadYet } from "@/lib/value-unknown";
import { queryClient } from "@/query-client";

/** A site's host, as a person reads it: `admin.example.com` for `https://admin.example.com`. */
export function hostOf(site: string): string {
  try {
    return new URL(site).host || site;
  } catch {
    return site;
  }
}

/**
 * The day a site was signed in to, in the person's locale: "Dec 8", with the year when it is not
 * this year, as Memory writes a day. Null for a date that doesn't parse, so the row leaves it out.
 */
export function dayOf(iso: string, now: Date = new Date()): string | null {
  const when = new Date(iso);
  if (Number.isNaN(when.getTime())) return null;
  return formatDate(when, {
    month: "short",
    day: "numeric",
    ...(when.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}

/**
 * SIGNED IN: the sites the person signed this Bot's browser in to, each with Sign out.
 *
 * A Bot's browser keeps its sign-ins (one profile per Bot, per person), so a site the person signed
 * it in to stays signed in for later conversations. This is where they see which, and take one back
 * without wiping the whole browser, as ChatGPT's cloud browser and Manus let a person do. Signing out
 * needs no control of the browser: it is the person's to do at any time.
 *
 * Only the person's own sign-ins, and only where the server offers the list (`botBrowserSignIns`),
 * which it does only where Bots have computers.
 */
export function BotBrowserSignIns({ agentId }: { agentId: string }) {
  const offered = useOffersBotBrowserSignIns();
  const sites = useQuery({
    ...botBrowserSignInsQueryOptions(agentId),
    enabled: offered,
  });
  const signOut = useMutation(
    signOutOfBotBrowserSiteMutationOptions(queryClient, agentId),
  );
  /** The site asked about before signing out, kept while the dialog closes so its title holds. */
  const [leaving, setLeaving] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  if (!offered) return null;
  return (
    <PageSection
      description="This Bot stays signed in to these sites in its browser."
      learnMore="Signing out of a site doesn't sign the Bot out of Google or another account the site signed you in with."
      title="Signed in"
    >
      {sites.isPending ? (
        <NotReadYet
          className="mt-4"
          loading="Loading the sites this Bot is signed in to"
          read={sites}
          rows={2}
          said="Couldn't load the sites this Bot is signed in to. Try again in a moment."
        />
      ) : sites.error ? (
        <FailureNotice
          className="mt-4"
          error={sites.error}
          own="Couldn't load the sites this Bot is signed in to. Try again in a moment."
        />
      ) : sites.data.length === 0 ? (
        <PageEmpty icon={IconWorld} title="No sites yet">
          When you sign this Bot in to a site, it shows here.
        </PageEmpty>
      ) : (
        <PageRows>
          {sites.data.map((signIn, index) => {
            const host = hostOf(signIn.site);
            const day = dayOf(signIn.signedInAt);
            const mine = signOut.variables === signIn.site;
            const pressing = signOut.isPending && mine;
            return (
              <div data-site={signIn.site} key={signIn.site}>
                <Item size="sm">
                  <ItemMedia variant="icon">
                    <IconWorld />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>{host}</ItemTitle>
                    {day ? (
                      <ItemDescription>{`Signed in ${day}`}</ItemDescription>
                    ) : null}
                  </ItemContent>
                  <ItemActions>
                    <Button
                      aria-label={`Sign out of ${host}`}
                      disabled={signOut.isPending}
                      onClick={() => {
                        signOut.reset();
                        setLeaving(signIn.site);
                        setAsking(true);
                      }}
                      size="sm"
                      variant="outline"
                    >
                      {pressing ? "Signing out…" : "Sign out"}
                    </Button>
                  </ItemActions>
                  {!asking && mine && signOut.error ? (
                    // Said on the row whose Sign out was refused, where the person is looking.
                    <ItemFooter>
                      <FailureNotice className="w-full" error={signOut.error} />
                    </ItemFooter>
                  ) : null}
                </Item>
                {index !== sites.data.length - 1 && <Separator />}
              </div>
            );
          })}
        </PageRows>
      )}
      <ConfirmDialog
        action="Sign out"
        error={signOut.error}
        onConfirm={() => {
          if (!leaving) return;
          const host = hostOf(leaving);
          signOut.mutate(leaving, {
            onSuccess: () => {
              setAsking(false);
              toast.add({ title: `Signed out of ${host}`, type: "success" });
            },
          });
        }}
        onOpenChange={setAsking}
        open={asking}
        pending={signOut.isPending}
        pendingAction="Signing out…"
        title={`Sign this Bot out of ${leaving ? hostOf(leaving) : "this site"}?`}
      >
        <p>
          Its browser forgets this sign-in. The Bot can't use the site as you
          until you sign it in again.
        </p>
      </ConfirmDialog>
    </PageSection>
  );
}
