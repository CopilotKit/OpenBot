import type { ComponentType } from "react";
import { useState } from "react";
import {
  IconLink,
  IconPin,
  IconShare,
  IconUsersGroup,
} from "@/components/icons";
import { copyText } from "@/components/settings/linked-accounts";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { ONLY_ON_THIS_COMPUTER, useOutsideLink } from "@/lib/public-address";
import {
  AffectedRows,
  CardLabel,
  CardRows,
  ChangeRows,
} from "./admin-card-parts";
import { BotCardFrame, type StateWords, useAskedBot } from "./bot-card-frame";
import {
  affectedOf,
  changeLinesOf,
  type ShareBotAction,
  type ShareBotResult,
  shareBotResultOf,
} from "./bot-tool-results";
import type { SettingsToolCardProps } from "./registry";
import type { SettingsChange } from "./settings-change-card";

/**
 * `share_bot`, drawn as the Bot's Sharing page draws it: who it is published to, its link with
 * Copy link, and who an admin pinned it for. A change also says who gained it and who lost it, by
 * name, as the approval card did before it was made. Live and after a reload, from the answer alone.
 */

const ACTIONS: Record<
  ShareBotAction,
  {
    icon: ComponentType<{ className?: string }>;
    running: string;
    done: string;
    takes?: boolean;
  }
> = {
  read: { icon: IconShare, running: "Reading", done: "Sharing" },
  publish: { icon: IconShare, running: "Publishing", done: "Published" },
  unpublish: {
    icon: IconShare,
    running: "Unpublishing",
    done: "Not shared",
    takes: true,
  },
  assign: { icon: IconPin, running: "Assigning", done: "Assigned" },
  unassign: {
    icon: IconPin,
    running: "Changing",
    done: "Unassigned",
    takes: true,
  },
};

/** What was done, in the past tense: the tool's summary is the sentence the approval asked with. */
const DONE_CAPTION: Record<ShareBotAction, string> = {
  read: "Who can use it, as Sharing shows it.",
  publish: "Published. Here's who can use it now.",
  unpublish: "No longer shared.",
  assign: "Pinned at the top of their Bots lists.",
  unassign: "No longer pinned on their Bots lists.",
};

const actionOf = (value: unknown): ShareBotAction | undefined =>
  typeof value === "string" && Object.hasOwn(ACTIONS, value)
    ? (value as ShareBotAction)
    : undefined;

/** Who it reaches, as the Sharing page's Published row says it. */
function publishedTo(result: ShareBotResult): string {
  if (result.audience === "everyone") return "To everyone in the organization";
  const reached = [
    ...result.people,
    ...result.teams.map((team) => team.name),
    ...result.groups.map((group) => `group ${group}`),
  ];
  return reached.length > 0 ? `To ${reached.join(", ")}` : "To nobody yet";
}

/** The Link row: opens a private conversation with it, and copies the whole address. */
function LinkRow({ path }: { path: string }) {
  const [copied, setCopied] = useState<boolean | null>(null);
  // On this OpenBot's own web address: OpenBot Desktop's page may be served from this computer.
  const { href: address, onlyHere } = useOutsideLink(path);
  return (
    <>
      <Item size="sm">
        <ItemMedia variant="icon">
          <IconLink />
        </ItemMedia>
        <ItemContent className="min-w-0">
          <ItemTitle>Link</ItemTitle>
          <ItemDescription>
            {onlyHere
              ? `Opens a private conversation with it. ${ONLY_ON_THIS_COMPUTER}`
              : "Opens a private conversation with it."}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          <Button
            onClick={async () =>
              setCopied(await copyText(address, navigator.clipboard))
            }
            size="sm"
            variant="outline"
          >
            {copied ? "Copied" : "Copy link"}
          </Button>
        </ItemActions>
      </Item>
      {copied === false ? (
        <p className="px-3 pb-2.5 text-destructive text-xs" role="alert">
          Couldn't copy the link. Open Sharing and copy it there.
        </p>
      ) : null}
    </>
  );
}

/** The Sharing page's sections, as they now stand. */
function SharingNow({ result }: { result: ShareBotResult }) {
  if (!result.published)
    return (
      <CardRows>
        <Item size="sm">
          <ItemMedia variant="icon">
            <IconShare />
          </ItemMedia>
          <ItemContent className="min-w-0">
            <ItemTitle>
              {result.visibility === "public"
                ? "Everyone in the organization can use it"
                : "Not published"}
            </ItemTitle>
            <ItemDescription>
              {result.visibility === "public"
                ? "It's public. Publish it to get a link to share."
                : result.mine
                  ? "Only you can use it."
                  : "Only its owner can use it."}
            </ItemDescription>
          </ItemContent>
        </Item>
      </CardRows>
    );
  return (
    <div className="flex flex-col gap-3">
      <div>
        <CardLabel>Published</CardLabel>
        <CardRows>
          <Item size="sm">
            <ItemMedia variant="icon">
              <IconShare />
            </ItemMedia>
            <ItemContent className="min-w-0">
              {/* Every name is read, so the line wraps; an address may break anywhere. */}
              <ItemTitle className="line-clamp-none block w-auto [overflow-wrap:anywhere]">
                {publishedTo(result)}
              </ItemTitle>
              <ItemDescription>
                {result.visibleToTeam
                  ? "Each person's conversations with it are private."
                  : "Other people can't see it until it has a real name and a description."}
              </ItemDescription>
            </ItemContent>
          </Item>
          {result.link ? (
            <>
              <Separator />
              <LinkRow path={result.link} />
            </>
          ) : null}
        </CardRows>
      </div>
      {result.assignedTo.length > 0 ? (
        <div>
          <CardLabel>Assigned to</CardLabel>
          <CardRows>
            {result.assignedTo.map((name, index) => (
              <div key={name}>
                {index > 0 ? <Separator /> : null}
                <Item size="sm">
                  <ItemMedia variant="icon">
                    <IconUsersGroup />
                  </ItemMedia>
                  <ItemContent className="min-w-0">
                    <ItemTitle>{name}</ItemTitle>
                    <ItemDescription>
                      Pinned at the top of their Bots list. They can't hide it.
                    </ItemDescription>
                  </ItemContent>
                </Item>
              </div>
            ))}
          </CardRows>
        </div>
      ) : null}
    </div>
  );
}

export function ShareBotCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const result = shareBotResultOf(output);
  const action = result?.action ?? actionOf(args.action);
  const asked = useAskedBot(args);
  const look = action ? ACTIONS[action] : ACTIONS.read;
  const words: StateWords = { running: look.running, done: look.done };
  // A read changes nothing: its badge is the Bot's sharing as it stands, never "Not changed".
  if (action === "read")
    Object.assign(words, {
      done: result?.published ? "Published" : "Not published",
      refused: "Not read",
      failed: "Couldn't be read",
    });
  return (
    <BotCardFrame
      bot={result?.bot ?? asked}
      caption={
        result && state === "done" ? DONE_CAPTION[result.action] : undefined
      }
      doneTone={
        action === "read"
          ? result?.published
            ? "positive"
            : "neutral"
          : look.takes
            ? "caution"
            : "positive"
      }
      fallbackTitle="Your Bot"
      icon={look.icon}
      {...(result && state === "done"
        ? { link: { to: result.screen.path, label: "Open Sharing" } }
        : {})}
      {...(reason ? { reason } : {})}
      state={state}
      stateWords={words}
    >
      {result && state === "done" ? (
        <>
          <SharingNow result={result} />
          {result.affected ? (
            <div>
              <CardLabel>
                {action === "unpublish" ? "Who lost it" : "Who it reaches"}
              </CardLabel>
              <AffectedRows affected={result.affected} />
            </div>
          ) : null}
        </>
      ) : null}
    </BotCardFrame>
  );
}

/** The approval card's body while a sharing change waits: who it is published to, and who gains or loses it. */
export function ShareBotApproval({
  change,
  args,
}: {
  tool: string;
  args: Record<string, unknown>;
  change: SettingsChange;
}) {
  const action = actionOf(args.action);
  const lines = changeLinesOf(change.changes);
  const affected = affectedOf(change.affected);
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm">{change.summary}</p>
      {lines.length > 0 ? (
        <ChangeRows
          changes={lines}
          icon={
            action === "assign" || action === "unassign" ? IconPin : IconShare
          }
        />
      ) : null}
      {affected ? (
        <div>
          <CardLabel>
            {action === "unpublish" ? "Who loses it" : "Who it reaches"}
          </CardLabel>
          <AffectedRows affected={affected} />
        </div>
      ) : null}
    </div>
  );
}
