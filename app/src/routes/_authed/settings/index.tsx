import { createFileRoute } from "@tanstack/react-router";
import {
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { CompanySignInSection } from "@/components/settings/company-sign-in";
import { DeleteAccountSection } from "@/components/settings/delete-account";
import { KeyboardShortcutRows } from "@/components/settings/keyboard-shortcuts";
import { MessageListPreference } from "@/components/settings/message-list-preference";
import { NameRow } from "@/components/settings/profile";
import { StandingInstructionsRow } from "@/components/settings/standing-instructions";
import { StarOnGitHubButton } from "@/components/settings/star-on-github";
import { ThemeRow } from "@/components/settings/theme-row";
import { UsageDataSection } from "@/components/settings/usage-data";
import { GeneralRows } from "@/components/settings-frame/general-rows";
import { Separator } from "@/components/ui/separator";
import {
  asksCompanySignIn,
  companySignInQueryOptions,
} from "@/lib/auth/company-sign-in";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { KEYBOARD_SHORTCUTS_SECTION } from "@/lib/hotkeys/hotkeys";
import { useRedesignDrawn } from "@/lib/redesign-drawn";
import { loadFirstScreenAfter } from "@/lib/route-data";
import { instructionsQueryOptions } from "@/lib/settings/queries";
import { SkinPicker } from "@/skins/skin-picker";

export const Route = createFileRoute("/_authed/settings/")({
  /*
   * Asks only for what the page would ask for: the company sign-in is skipped in the personal
   * edition, which has none, and where the deployment signs people in itself (`asksCompanySignIn`),
   * because `ensureQueryData` ignores the `enabled` the section sets and
   * would send a read the page leaves out on purpose. Nothing under Settings guarantees the
   * capabilities, so they are read here within the same short wait as the rest, and a failed or late read counts
   * as unknown, as in the section.
   */
  loader: async ({ context }) => {
    // A router built without the app's context, as some tests build, has nothing to warm.
    if (!context.queryClient) return;
    const { queryClient } = context;
    await loadFirstScreenAfter(queryClient, {
      deciding: [deploymentCapabilitiesQueryOptions()],
      always: [instructionsQueryOptions()],
      choose: () =>
        asksCompanySignIn(
          queryClient.getQueryData(
            deploymentCapabilitiesQueryOptions().queryKey,
          ),
        )
          ? [companySignInQueryOptions()]
          : [],
    });
  },
  component: RouteComponent,
});

function RouteComponent() {
  /*
   * The measurements that used to be written out here now live in `PageShell`, which Skills, Admin
   * and this screen all render through. The reason they match is no longer that somebody remembered
   * to copy them.
   *
   * Connected accounts used to be a section below. It is its own screen now: a connector can need
   * more from a person than one switch, and a section cannot grow a page's worth of that. So is the
   * AI Bots run on (AI providers): several providers, each with a page of its own.
   */
  /*
   * The new design: Preferences and the organization's pages as one list (on a phone, all of
   * Settings), then what General has always held, each section unchanged.
   */
  if (useRedesignDrawn())
    return (
      <PageShell phoneTitle="Settings" title="General">
        <PageSection title="About you">
          <PageRows>
            <NameRow />
            <StandingInstructionsRow />
          </PageRows>
        </PageSection>
        <GeneralRows />
        <CompanySignInSection />
        <UsageDataSection />
        <PageSection title="Appearance">
          <PageRows>
            <SkinPicker />
          </PageRows>
          <MessageListPreference />
        </PageSection>
        <PageSection id={KEYBOARD_SHORTCUTS_SECTION} title="Keyboard shortcuts">
          <KeyboardShortcutRows />
        </PageSection>
        <PageSection title="OpenBot">
          <StarOnGitHubButton />
        </PageSection>
        <DeleteAccountSection />
      </PageShell>
    );
  return (
    <PageShell
      // OpenBot itself, not one of this person's settings, so beside the title, not in the list.
      action={<StarOnGitHubButton />}
      description="Set your name, how OpenBot looks, and the instructions every Bot follows."
      title="General"
    >
      {/*
       * What OpenBot and every Bot know of the person, first: their name and how they want things done. Both are free
       * text, so both are a summary that opens a dialog.
       */}
      <PageSection title="About you">
        <PageRows>
          <NameRow />
          <Separator />
          <StandingInstructionsRow />
        </PageRows>
      </PageSection>
      {/* Only where the organization has identity providers: the person's company account, and the way to link it. */}
      <CompanySignInSection />
      {/* Only in OpenBot Desktop, which sends usage data and keeps this choice. */}
      <UsageDataSection />
      <PageSection title="Appearance">
        <PageRows>
          <ThemeRow />
          <Separator />
          <SkinPicker />
        </PageRows>
        <MessageListPreference />
      </PageSection>
      {/* Every app shortcut, from the registry the listeners match against. */}
      <PageSection id={KEYBOARD_SHORTCUTS_SECTION} title="Keyboard shortcuts">
        <KeyboardShortcutRows />
      </PageSection>
      {/* Last, as GitHub and every settings page put it: deleting the account. */}
      <DeleteAccountSection />
    </PageShell>
  );
}
