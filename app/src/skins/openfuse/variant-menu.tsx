import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { BrandName } from "@/components/edition/brand-name";
import { navigationRender } from "@/components/edition/team-features-dialog";
import {
  IconHome,
  IconInbox,
  IconLogout,
  IconMessageCircle,
  IconMessages,
  IconPlus,
  IconSearch,
  IconUsers,
  IconUsersGroup,
} from "@/components/icons";
import {
  COMMAND_MENU_KEYS,
  openCommandMenu,
  useBeforeCommandNavigate,
} from "@/components/navigation/command-menu";
import { useOpenPhoneList } from "@/components/redesign-shell/side-panel/phone-list";
import {
  openSignedOutPage,
  signOutMutationOptions,
} from "@/lib/auth/mutations";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { useSignOutOffered } from "@/lib/auth/sign-out-offered";
import { appConfig } from "@/lib/generated/application-config";
import { useInboxCount } from "@/lib/inbox/queries";
import { sidebarNavigation, useNavigationItems } from "@/lib/navigation";
import { queryClient } from "@/query-client";
import { useFuse } from "./context";
import { NewChatLink } from "./links";
import {
  Divider,
  ErrorNotice,
  FuseButton,
  FuseLinkButton,
  FuseSheet,
  fuseText,
  LinkRow,
} from "./ui";

/**
 * OPENFUSE'S MENU IN THE NEW DESIGN, behind the header's round menu button, in OpenFuse's own sheet.
 * From the top: the centre Bot's main chat, a new chat with it, the command palette; its subthreads
 * and every Bot, which open the new design's own lists in its side panel (with their pins, order,
 * groups, row options and New Subthread); Inbox; then Home and OpenBot's one navigation list; and
 * Sign out.
 *
 * It lists no conversation of its own: each row is the new design's list or OpenBot's navigation.
 */
export function FuseMenu({
  onClose,
  openMainChat,
}: {
  onClose: () => void;
  openMainChat: (botId: string) => void;
}) {
  const { bot } = useFuse();
  const user = useQuery(currentUserQueryOptions());
  const navigate = useNavigate();
  const signOut = useMutation(signOutMutationOptions(queryClient));
  const signOutOffered = useSignOutOffered();
  const openList = useOpenPhoneList();
  const forReview = useInboxCount() ?? 0;
  // Chief of Staff is the Inbox in the new design, drawn above with what is for review.
  const navigation = sidebarNavigation(useNavigationItems()).filter(
    (item) => item.id !== "chief-of-staff",
  );
  // Opened over this sheet with Cmd/Ctrl+K, the menu closes it before it navigates.
  useBeforeCommandNavigate(onClose);
  const botName = bot?.name ?? "your Bot";

  return (
    <FuseSheet
      onClose={onClose}
      subtitle={user.data?.name || user.data?.email}
      title={appConfig.brand.productName}
    >
      <nav aria-label="Menu" className="flex flex-col gap-3.5">
        <LinkRow
          detail={`Your ongoing conversation with ${botName}`}
          icon={IconMessageCircle}
          render={
            bot ? (
              <button
                onClick={() => {
                  onClose();
                  openMainChat(bot.id);
                }}
                type="button"
              />
            ) : (
              <Link onClick={onClose} to="/" />
            )
          }
          title="Main chat"
        />
        <FuseLinkButton
          icon={IconPlus}
          primary
          render={<NewChatLink agentId={bot?.id} onClick={onClose} />}
        >
          New chat
        </FuseLinkButton>
        <LinkRow
          detail="Open any page, Bot or conversation"
          icon={IconSearch}
          render={
            <button
              aria-keyshortcuts={COMMAND_MENU_KEYS}
              onClick={() => {
                onClose();
                openCommandMenu();
              }}
              type="button"
            />
          }
          title="Command palette"
        />
        <div className="mt-3 flex items-center justify-between">
          <h2 className={fuseText.heading}>Conversations</h2>
          <FuseLinkButton
            icon={IconUsersGroup}
            render={<Link onClick={onClose} to="/channel/new" />}
            small
          >
            New group
          </FuseLinkButton>
        </div>
        <div>
          <LinkRow
            detail={
              bot
                ? `Everything ${botName} carries for you`
                : "Everything your Bots carry for you"
            }
            icon={IconMessages}
            render={
              <button
                data-fuse-list="chats"
                onClick={() => {
                  onClose();
                  openList("chats", {}, bot?.id);
                }}
                type="button"
              />
            }
            title="Subthreads"
          />
          <LinkRow
            detail="Each Bot's own chat, in your order"
            icon={IconUsers}
            render={
              <button
                data-fuse-list="bots"
                onClick={() => {
                  onClose();
                  openList("bots");
                }}
                type="button"
              />
            }
            tint="plain"
            title="Bots"
          />
          <LinkRow
            detail="What your Bots need from you"
            icon={IconInbox}
            render={
              <Link
                aria-label={
                  forReview > 0 ? `Inbox, ${forReview} for review` : "Inbox"
                }
                onClick={onClose}
                to="/inbox"
              />
            }
            tint="plain"
            title="Inbox"
            trailing={
              forReview > 0 ? (
                <span
                  aria-hidden="true"
                  className="grid h-5 min-w-5 place-items-center rounded-full bg-[var(--openfuse-accent)] px-1.5 font-semibold text-[11px] text-[var(--openfuse-on-accent)] tabular-nums"
                >
                  {forReview}
                </span>
              ) : null
            }
          />
        </div>
        <Divider className="my-1.5" />
        <div>
          <LinkRow
            icon={IconHome}
            render={<Link onClick={onClose} to="/" />}
            title="Home"
          />
          {/* OpenBot's own destinations, from the one list its sidebar draws. */}
          {navigation.map((item) => (
            <LinkRow
              icon={item.icon}
              key={item.id}
              render={navigationRender(item, { onClick: onClose })}
              tint={item.section !== "primary" ? "plain" : "sky"}
              title={<BrandName>{item.label}</BrandName>}
            />
          ))}
        </div>
        {signOutOffered ? (
          <>
            <FuseButton
              className="self-start"
              danger
              disabled={signOut.isPending}
              icon={IconLogout}
              onClick={async () => {
                const { leaving } = await signOut.mutateAsync();
                if (!leaving) await openSignedOutPage(navigate);
              }}
              small
            >
              {signOut.isPending ? "Signing out…" : "Sign out"}
            </FuseButton>
            <ErrorNotice failure={signOut.error} />
          </>
        ) : null}
      </nav>
    </FuseSheet>
  );
}
