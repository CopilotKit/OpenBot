import { createFileRoute } from "@tanstack/react-router";
import React from "react";
import {
  type Icon,
  IconArrowLeft,
  IconArrowRight,
  IconCommand,
  IconKeyboard,
  IconLayoutSidebar,
  IconSettings,
  IconTap,
} from "@/components/icons";
import {
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { CompanySignInSection } from "@/components/settings/company-sign-in";
import { DeleteAccountSection } from "@/components/settings/delete-account";
import { MessageListPreference } from "@/components/settings/message-list-preference";
import { NameRow } from "@/components/settings/profile";
import { StandingInstructionsRow } from "@/components/settings/standing-instructions";
import { StarOnGitHubButton } from "@/components/settings/star-on-github";
import { ThemeRow } from "@/components/settings/theme-row";
import { UsageDataSection } from "@/components/settings/usage-data";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import {
  asksCompanySignIn,
  companySignInQueryOptions,
} from "@/lib/auth/company-sign-in";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import {
  formatHotkey,
  HOTKEYS,
  type HotkeyId,
  hotkeyCombos,
  isHotkeyAvailable,
  KEYBOARD_SHORTCUTS_SECTION,
} from "@/lib/hotkeys/hotkeys";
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
  const hotkeys = HOTKEYS.filter(isHotkeyAvailable);
  /*
   * The measurements that used to be written out here now live in `PageShell`, which Skills, Admin
   * and this screen all render through. The reason they match is no longer that somebody remembered
   * to copy them.
   *
   * Connected accounts used to be a section below. It is its own screen now: a connector can need
   * more from a person than one switch, and a section cannot grow a page's worth of that. So is the
   * AI Bots run on (AI providers): several providers, each with a page of its own.
   */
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
      {/*
       * Drawn from the same registry the listeners match against, so this list is what the keys
       * actually do rather than what somebody remembered they did. Read-only on purpose: these
       * are not rebindable, and a row with nothing to click says so by having nothing to click.
       */}
      <PageSection id={KEYBOARD_SHORTCUTS_SECTION} title="Keyboard shortcuts">
        <PageRows>
          {hotkeys.map((hotkey, index) => (
            <React.Fragment key={hotkey.id}>
              <Item size="sm">
                <ItemMedia variant="icon">
                  <HotkeyIcon id={hotkey.id} />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{hotkey.label}</ItemTitle>
                  <ItemDescription>{hotkey.description}</ItemDescription>
                </ItemContent>
                <ItemActions>
                  {/* Every set of keys that does it here, "or" between them: ⌘N, or ⌘⇧O in OpenBot Desktop. */}
                  <span className="flex items-center gap-1">
                    {hotkeyCombos(hotkey).map((combo, comboIndex) => (
                      <React.Fragment key={formatHotkey(combo).join("+")}>
                        {comboIndex > 0 ? (
                          <span className="px-0.5 text-muted-foreground text-xs">
                            or
                          </span>
                        ) : null}
                        {formatHotkey(combo).map((part) => (
                          <kbd
                            className="inline-flex h-8 min-w-8 items-center justify-center rounded-md bg-secondary px-1.5 font-sans text-base text-muted-foreground"
                            key={part}
                          >
                            {part}
                          </kbd>
                        ))}
                      </React.Fragment>
                    ))}
                  </span>
                </ItemActions>
              </Item>
              {index !== hotkeys.length - 1 && <Separator />}
            </React.Fragment>
          ))}
        </PageRows>
      </PageSection>
      {/* Last, as GitHub and every settings page put it: deleting the account. */}
      <DeleteAccountSection />
    </PageShell>
  );
}

/**
 * Each shortcut's mark on its row's tile, as the design gives every row of Settings one. New
 * conversation is the design's own; the rest say what their keys do.
 */
const HOTKEY_ICONS: Record<HotkeyId, Icon> = {
  "new-chat": IconTap,
  "command-menu": IconCommand,
  settings: IconSettings,
  back: IconArrowLeft,
  forward: IconArrowRight,
  "toggle-sidebar": IconLayoutSidebar,
  "keyboard-shortcuts": IconKeyboard,
};

function HotkeyIcon({ id }: { id: HotkeyId }) {
  const Glyph = HOTKEY_ICONS[id];
  return <Glyph />;
}
