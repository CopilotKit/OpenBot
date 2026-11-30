import { STAR_ON_GITHUB } from "@openbot/shared/notices";
import { IconBrandGithub } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { OPENBOT_REPO_URL } from "@/components/star-prompt/star-prompt";
import { buttonVariants } from "@/components/ui/button";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { recordNudge } from "@/lib/notices";
import {
  dismissNoticeMutationOptions,
  useUserPreferences,
} from "@/lib/settings/message-list";
import { queryClient } from "@/query-client";

/**
 * Settings → General's permanent way to star OpenBot on GitHub: the quiet half of the ask whose
 * active half is the card above the message box (`components/star-prompt/star-prompt.tsx`).
 *
 * A button with the GitHub mark on the page's title row, not a row in the list: it is about
 * OpenBot itself, not one of the person's settings, and as the list's last row it read as one more
 * setting.
 *
 * Only in the personal edition, like the card: a team's or a company's OpenBot never asks its
 * people for a star. Unlike the card it stays after an answer, because somebody who said Not now
 * may want it later and this is where they would look. Pressing it is counted under `settings`, and
 * answers the card, so somebody who starred from here is not asked again.
 */
export function StarOnGitHubButton() {
  const { data: capabilities } = useQuery(deploymentCapabilitiesQueryOptions());
  const { data: preferences, userId } = useUserPreferences();
  const dismiss = useMutation(
    dismissNoticeMutationOptions(queryClient, userId),
  );
  if (capabilities?.edition !== "personal") return null;

  return (
    <a
      className={buttonVariants({ size: "sm", variant: "outline" })}
      href={OPENBOT_REPO_URL}
      onClick={() => {
        void recordNudge(STAR_ON_GITHUB, "clicked", "settings");
        if (
          preferences &&
          !(preferences.dismissedNotices ?? []).includes(STAR_ON_GITHUB)
        )
          dismiss.mutate(STAR_ON_GITHUB);
      }}
      rel="noopener noreferrer"
      target="_blank"
    >
      <IconBrandGithub />
      Star on GitHub
    </a>
  );
}
