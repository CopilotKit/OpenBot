import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { BrandName } from "@/components/edition/brand-name";
import { NavigationTarget } from "@/components/edition/team-features-dialog";
import {
  IconInbox,
  IconLogout,
  IconMessages,
  IconSearch,
  IconStack2,
  IconUsers,
} from "@/components/icons";
import {
  COMMAND_MENU_KEYS,
  CommandMenuKeys,
  openCommandMenu,
  useBeforeCommandNavigate,
} from "@/components/navigation/command-menu";
import { useOpenPhoneList } from "@/components/redesign-shell/side-panel/phone-list";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  openSignedOutPage,
  signOutMutationOptions,
} from "@/lib/auth/mutations";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { useSignOutOffered } from "@/lib/auth/sign-out-offered";
import { appConfig } from "@/lib/generated/application-config";
import { useInboxCount } from "@/lib/inbox/queries";
import {
  isNavigationLink,
  sidebarNavigation,
  useNavigationItems,
} from "@/lib/navigation";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import { FOCUS } from "./kit";

/** A row in the menu: a line glyph and the place's name, at least 48px tall. */
const ROW = cn(
  "openduet-type-nav flex min-h-12 w-full items-center gap-3 rounded-[22px] px-3 font-medium text-openduet-ink transition-colors duration-[120ms] motion-reduce:transition-none hover:bg-openduet-tile active:bg-openduet-tile [&_svg]:shrink-0 [&>svg]:text-openduet-ink-2",
  FOCUS,
);
/** A row with a glyph, a name and a line under it. */
const TALL_ROW = cn(
  "flex min-h-[52px] w-full items-center gap-3 rounded-[24px] px-2.5 py-1.5 text-left hover:bg-openduet-tile",
  FOCUS,
);
const HERE = { className: "bg-openduet-tile" };

/**
 * OPENDUET'S MENU IN THE NEW DESIGN, behind the header's left disc. From the top: the product's name
 * and who is signed in; Chat (Home, where a message goes to any Bot); the command palette; the
 * person's Bots and their subthreads, which open the new design's own lists in its side panel, with
 * their order, groups, pins and New Bot; Inbox, with what is for review; then the pages that set things
 * up; Settings, where the skin is chosen; and Sign out.
 *
 * It lists nothing of its own: every row is the new design's list or OpenBot's one navigation list.
 */
export function DuetMenu({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const navigate = useNavigate();
  const { data: user } = useQuery(currentUserQueryOptions());
  const signOut = useMutation(signOutMutationOptions(queryClient));
  const signOutOffered = useSignOutOffered();
  const openList = useOpenPhoneList();
  const forReview = useInboxCount() ?? 0;
  const close = () => onOpenChange(false);
  // Opened over this drawer with Cmd/Ctrl+K, the menu closes it before it navigates.
  useBeforeCommandNavigate(close);
  /*
   * OpenBot's one navigation list: Settings on its own. Chief of Staff is the Inbox in the new design,
   * drawn above with what is for review.
   */
  const navigation = sidebarNavigation(useNavigationItems());
  const settings = navigation
    .filter(isNavigationLink)
    .find((item) => item.id === "settings");
  const places = navigation.filter(
    (item) => item.id !== "settings" && item.id !== "chief-of-staff",
  );

  return (
    <Sheet onOpenChange={onOpenChange} open={open}>
      {/* No close button: the drawer closes on the screen beside it, on Escape, and on a row. */}
      <SheetContent
        className="w-[340px] max-w-[calc(100vw-48px)] gap-0 border-openduet-hair bg-openduet-surface p-0 text-openduet-ink sm:max-w-[340px]"
        data-openduet-menu=""
        showCloseButton={false}
        side="left"
      >
        <SheetHeader
          className="px-5 pt-5 pb-3 in-data-[desktop-titlebar=overlay]:pt-12"
          data-desktop-drag="deep"
        >
          <SheetTitle className="openduet-type-display font-semibold text-openduet-ink">
            <BrandName>{appConfig.brand.productName}</BrandName>
          </SheetTitle>
          <SheetDescription className="openduet-type-sub truncate text-openduet-ink-2">
            {user?.name || user?.email}
          </SheetDescription>
        </SheetHeader>
        <nav
          aria-label="Menu"
          className="flex min-h-0 flex-1 flex-col overflow-y-auto px-3 pb-4"
        >
          <Link
            activeOptions={{ exact: true }}
            activeProps={HERE}
            className={TALL_ROW}
            onClick={close}
            to="/"
          >
            <Glyph accent>
              <IconStack2 size={24} stroke={1.9} />
            </Glyph>
            <RowText line="Start a conversation with any Bot" name="Chat" />
          </Link>
          <button
            aria-keyshortcuts={COMMAND_MENU_KEYS}
            className={TALL_ROW}
            onClick={() => {
              close();
              openCommandMenu();
            }}
            type="button"
          >
            <Glyph>
              <IconSearch size={22} stroke={1.9} />
            </Glyph>
            <RowText
              line="Open any page, Bot or conversation"
              name="Command palette"
            />
            <CommandMenuKeys className="ml-auto max-md:hidden" />
          </button>
          <button
            className={TALL_ROW}
            data-duet-list="bots"
            onClick={() => {
              close();
              openList("bots");
            }}
            type="button"
          >
            <Glyph>
              <IconUsers size={22} stroke={1.9} />
            </Glyph>
            <RowText line="Each Bot's own chat, in your order" name="Bots" />
          </button>
          <button
            className={TALL_ROW}
            data-duet-list="chats"
            onClick={() => {
              close();
              openList("chats");
            }}
            type="button"
          >
            <Glyph>
              <IconMessages size={22} stroke={1.9} />
            </Glyph>
            <RowText line="The work each Bot carries" name="Subthreads" />
          </button>
          <Link
            activeProps={HERE}
            aria-label={
              forReview > 0 ? `Inbox, ${forReview} for review` : "Inbox"
            }
            className={TALL_ROW}
            onClick={close}
            to="/inbox"
          >
            <Glyph>
              <IconInbox size={22} stroke={1.9} />
            </Glyph>
            <RowText line="What your Bots need from you" name="Inbox" />
            {forReview > 0 ? (
              <span
                aria-hidden
                className="openduet-type-caption ml-auto grid h-5 min-w-5 place-items-center rounded-full bg-openduet-accent px-1.5 font-semibold text-openduet-on-accent tabular-nums"
              >
                {forReview}
              </span>
            ) : null}
          </Link>
          <div className="mt-2 flex shrink-0 flex-col border-openduet-hair border-t pt-2">
            {places.map((place) => (
              <NavigationTarget
                activeProps={HERE}
                className={ROW}
                item={place}
                key={place.id}
                onClick={close}
              >
                <place.icon size={22} stroke={1.8} />
                {place.label}
              </NavigationTarget>
            ))}
            {settings ? (
              <Link
                activeProps={HERE}
                className={ROW}
                onClick={close}
                to={settings.to}
              >
                <settings.icon size={22} stroke={1.8} />
                {settings.label}
              </Link>
            ) : null}
            {signOutOffered ? (
              <button
                className={ROW}
                disabled={signOut.isPending}
                onClick={async () => {
                  const { leaving } = await signOut.mutateAsync();
                  close();
                  if (!leaving) await openSignedOutPage(navigate);
                }}
                type="button"
              >
                <IconLogout size={22} stroke={1.8} />
                {signOut.isPending ? "Signing out…" : "Sign out"}
              </button>
            ) : null}
          </div>
        </nav>
      </SheetContent>
    </Sheet>
  );
}

function Glyph({
  children,
  accent = false,
}: {
  children: ReactNode;
  accent?: boolean;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-6 shrink-0 place-items-center",
        accent ? "text-openduet-accent" : "text-openduet-ink-2",
      )}
    >
      {children}
    </span>
  );
}

/** A name in the row's ink, and one line under it, cut short. */
function RowText({ name, line }: { name: ReactNode; line: ReactNode }) {
  return (
    <span className="min-w-0 flex-1">
      <span className="block truncate font-medium text-[18px] text-openduet-ink leading-[22px]">
        {name}
      </span>
      <span className="block truncate text-[13px] text-openduet-ink-2 leading-[17px]">
        {line}
      </span>
    </span>
  );
}
