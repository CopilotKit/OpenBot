import { useId } from "react";
import { asksOf } from "@/components/bot-profile/attention";
import {
  IconInbox,
  IconLayoutGrid,
  IconMessage,
  IconUserCircle02,
  ListIcon,
} from "@/components/icons";
import { useBotAttention } from "@/lib/channels/unread";
import { useInboxCount } from "@/lib/inbox/queries";

/**
 * THE PHONE'S BOTTOM TAB BAR: Subthreads, Bots, Inbox and Account, the same four places the desktop's
 * rails reach. Home is the button at the top of each list.
 *
 * It shows at Home, on the Subthreads, Bots and Inbox lists and in Settings; never in a conversation,
 * where the message box has the foot of the screen, and never while typing (phone-states.css hides
 * it under `data-typing`). Each tab is a link in a `nav` named OpenBot, the current one marked
 * `aria-current="page"`. Inbox's badge is the number waiting for review, drawn for the eye and said
 * as "N for review" to a screen reader.
 *
 * While a Bot in a group is carried in the Bots list, the tabs give way to Ungroup (`data-phone-ungroup`,
 * which the list's drag offers and marks), as the rail's foot does on a computer.
 *
 * Measures (prototype 3915-3922, 4000-4012, 4066-4069; geometry `.phoneRoutes` and `#phoneHome`,
 * 390x768 to 844): 76px tall with a 12px safe bottom, tabs 56px with a 22px icon over a 12px label,
 * a 44px row with the icon beside its label in a short landscape window.
 */

const IconAccount = IconUserCircle02;

export type PhoneTab = "subthreads" | "bots" | "inbox" | "account";

/** The number of things waiting for the person's review, across every Bot: what Inbox's badge says. */
export function useForReview(): number {
  // The number Inbox's For review tab shows, so the badge and the page agree; the Bots' asks stand
  // in only until the list has been read.
  const inbox = useInboxCount();
  const attention = useBotAttention();
  if (inbox !== undefined) return inbox;
  let count = 0;
  for (const bot of attention ?? []) count += asksOf(bot);
  return count;
}

export type PhoneTabBarProps = {
  /** The tab whose place is shown, or null at Home. */
  current: PhoneTab | null;
  /** Go to the tab's place; the tab already current scrolls its list to the top. */
  onTab: (tab: PhoneTab) => void;
  /** Override the count (tests, previews); by default the Bots' asks. */
  forReview?: number;
  className?: string;
};

const TABS: { tab: PhoneTab; label: string; Icon: typeof IconInbox }[] = [
  { tab: "subthreads", label: "Subthreads", Icon: IconMessage },
  { tab: "bots", label: "Bots", Icon: IconLayoutGrid },
  { tab: "inbox", label: "Inbox", Icon: IconInbox },
  { tab: "account", label: "Account", Icon: IconAccount },
];

export function PhoneTabBar(props: PhoneTabBarProps) {
  const counted = useForReview();
  const count = props.forReview ?? counted;
  const said = useId();
  return (
    <nav aria-label="OpenBot" className={props.className} data-phone-tabs="">
      {TABS.map(({ tab, label, Icon }) => {
        const current = props.current === tab;
        const badge = tab === "inbox" && count > 0;
        return (
          <button
            aria-current={current ? "page" : undefined}
            aria-describedby={badge ? said : undefined}
            data-phone-tab={tab}
            key={tab}
            onClick={() => props.onTab(tab)}
            type="button"
          >
            <span data-phone-tab-icon="">
              <Icon aria-hidden="true" />
              {badge ? (
                <b aria-hidden="true" data-phone-tab-badge="">
                  {count}
                </b>
              ) : null}
            </span>
            {label}
          </button>
        );
      })}
      {count > 0 ? (
        <span className="sr-only" id={said}>
          {`${count} for review`}
        </span>
      ) : null}
      {/* Offered over the tabs while a grouped Bot is carried in the Bots list: drop it here to take it out of its group. */}
      <div aria-hidden="true" data-phone-ungroup="">
        <ListIcon.leaveGroup />
        <span>Ungroup</span>
      </div>
    </nav>
  );
}
