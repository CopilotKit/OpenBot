import { UserCircle02Icon } from "@hugeicons/core-free-icons";
import { useId } from "react";
import { asksOf } from "@/components/bot-profile/attention";
import {
  defineIcon,
  IconInbox,
  IconLayoutGrid,
  IconMessage,
} from "@/components/icons";
import { useBotAttention } from "@/lib/channels/unread";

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
 * Measures (prototype 3915-3922, 4000-4012, 4066-4069; geometry `.phoneRoutes` and `#phoneHome`,
 * 390x768 to 844): 76px tall with a 12px safe bottom, tabs 56px with a 22px icon over a 12px label,
 * a 44px row with the icon beside its label in a short landscape window.
 */

const IconAccount = defineIcon("user-circle-02", UserCircle02Icon);

export type PhoneTab = "subthreads" | "bots" | "inbox" | "account";

/** The number of things waiting for the person's review, across every Bot: what Inbox's badge says. */
export function useForReview(): number {
  const attention = useBotAttention();
  let count = 0;
  for (const bot of attention ?? []) count += asksOf(bot);
  return count;
}

export type PhoneTabBarProps = {
  /** The tab whose place is shown, or null at Home. */
  current: PhoneTab | null;
  /** Where each tab goes. A tab already current scrolls its list to the top (Subthreads: all Bots). */
  hrefs: Record<PhoneTab, string>;
  onTab: (tab: PhoneTab, event: React.MouseEvent<HTMLAnchorElement>) => void;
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
          <a
            aria-current={current ? "page" : undefined}
            aria-describedby={badge ? said : undefined}
            data-phone-tab={tab}
            href={props.hrefs[tab]}
            key={tab}
            onClick={(event) => {
              if (
                event.defaultPrevented ||
                event.button !== 0 ||
                event.metaKey ||
                event.ctrlKey ||
                event.shiftKey ||
                event.altKey
              )
                return;
              event.preventDefault();
              props.onTab(tab, event);
            }}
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
          </a>
        );
      })}
      {count > 0 ? (
        <span className="sr-only" id={said}>
          {`${count} for review`}
        </span>
      ) : null}
    </nav>
  );
}
