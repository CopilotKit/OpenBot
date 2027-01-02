import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChannelItemContent } from "@/components/app-sidebar/channel-item-content";
import { IconLayoutList, IconListDetails } from "@/components/icons";
import { PageRows } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Segmented } from "@/components/ui/segmented";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { useExampleBot } from "@/lib/agents/example-bot";
import { failureSaid } from "@/lib/load-failure";
import { useConversationView } from "@/lib/settings/conversation-view";
import {
  saveUserPreferencesMutationOptions,
  useUserPreferences,
} from "@/lib/settings/message-list";
import { ValueUnknownLine, valueUnknown } from "@/lib/value-unknown";

/**
 * THE CONVERSATION LIST'S TWO CHOICES IN THE NEW DESIGN, rows of General's Preferences beside
 * Appearance and Skin, drawn as those are: an icon, the name, the choice at the end. Conversation
 * list picks the row's shape for this browser: Compact is the design's one-line row, Detailed adds
 * each subthread's Bot under its title wherever the list mixes Bots (Home), as the design's phone
 * list does. Message list emphasis, saved on the account, picks which of those two lines stands out,
 * and is asked only under Detailed, as before. The live list beside the page is the preview.
 */
export function ConversationListRows() {
  const preferences = useUserPreferences();
  const queryClient = useQueryClient();
  const save = useMutation(
    saveUserPreferencesMutationOptions(queryClient, preferences.userId),
  );
  const emphasis =
    (save.isPending ? save.variables?.messageListEmphasis : undefined) ??
    preferences.data?.messageListEmphasis;
  const [view, setView] = useConversationView();

  return (
    <>
      <Item data-pref="conversation-list" size="sm">
        <ItemMedia variant="icon">
          <IconLayoutList />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>Conversation list</ItemTitle>
        </ItemContent>
        <ItemActions>
          <Segmented
            label="Conversation list"
            onValueChange={setView}
            options={[
              { value: "compact", label: "Compact" },
              { value: "detailed", label: "Detailed" },
            ]}
            value={view}
          />
        </ItemActions>
      </Item>
      {view === "detailed" ? (
        <Item data-pref="message-list-emphasis" size="sm">
          <ItemMedia variant="icon">
            <IconListDetails />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>Message list emphasis</ItemTitle>
          </ItemContent>
          <ItemActions>
            <Select
              disabled={!preferences.data || save.isPending}
              onValueChange={(value) => {
                if (value === "agent" || value === "thread") {
                  save.mutate({ messageListEmphasis: value });
                }
              }}
              value={emphasis ?? null}
            >
              <SelectTrigger aria-label="Message list emphasis">
                <SelectValue>
                  {emphasis
                    ? emphasis === "agent"
                      ? "Bot name"
                      : "Conversation title"
                    : "Loading…"}
                </SelectValue>
              </SelectTrigger>
              <SelectContent align="end" alignItemWithTrigger={false}>
                <SelectItem value="thread">Conversation title</SelectItem>
                <SelectItem value="agent">Bot name</SelectItem>
              </SelectContent>
            </Select>
          </ItemActions>
        </Item>
      ) : null}
      {view === "detailed" ? <EmphasisUnknown /> : null}
      {save.isError ? (
        <p className="px-3 pb-3 text-sm text-destructive" role="alert">
          {failureSaid(save.error)}
        </p>
      ) : null}
    </>
  );
}

/**
 * Under Message list emphasis, while the account's choice isn't known (failed, offline or being asked
 * again): why its menu can't be opened, and Try again.
 */
function EmphasisUnknown() {
  const preferences = useUserPreferences();
  if (!valueUnknown(preferences)) return null;
  return (
    <div className="px-3 pb-3">
      <ValueUnknownLine
        read={preferences}
        said="Couldn't load your message list emphasis. Try again in a moment."
      />
      <Button
        onClick={() => void preferences.refetch()}
        size="sm"
        variant="ghost"
      >
        Try again
      </Button>
    </div>
  );
}

export function MessageListPreference() {
  const preferences = useUserPreferences();
  const queryClient = useQueryClient();
  const save = useMutation(
    saveUserPreferencesMutationOptions(queryClient, preferences.userId),
  );
  const emphasis =
    (save.isPending ? save.variables?.messageListEmphasis : undefined) ??
    preferences.data?.messageListEmphasis;
  const [view, setView] = useConversationView();
  const exampleBot = useExampleBot();

  return (
    <PageRows>
      <Item size="sm">
        <ItemContent>
          <ItemTitle>Conversation list</ItemTitle>
          <ItemDescription>
            Show each conversation on one line, or with its Bot's name above the
            title. This browser remembers your choice.
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          <Select
            value={view}
            onValueChange={(value) =>
              setView(value === "detailed" ? "detailed" : "compact")
            }
          >
            <SelectTrigger aria-label="Conversation list">
              <SelectValue>
                {view === "detailed" ? "Detailed" : "Compact"}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="compact">Compact</SelectItem>
              <SelectItem value="detailed">Detailed</SelectItem>
            </SelectContent>
          </Select>
        </ItemActions>
      </Item>
      {/* Which of the two lines stands out: a compact row has one, so only Detailed asks. */}
      {view === "detailed" ? <Separator /> : null}
      {view === "detailed" ? (
        <Item size="sm">
          <ItemContent>
            <ItemTitle>Message list emphasis</ItemTitle>
            <ItemDescription>
              Choose which line stands out in the sidebar.
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <Select
              value={emphasis ?? null}
              disabled={!preferences.data || save.isPending}
              onValueChange={(value) => {
                if (value === "agent" || value === "thread") {
                  save.mutate({ messageListEmphasis: value });
                }
              }}
            >
              <SelectTrigger aria-label="Message list emphasis">
                <SelectValue>
                  {emphasis
                    ? emphasis === "agent"
                      ? "Bot name"
                      : "Conversation title"
                    : "Loading…"}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="thread">Conversation title</SelectItem>
                <SelectItem value="agent">Bot name</SelectItem>
              </SelectContent>
            </Select>
          </ItemActions>
        </Item>
      ) : null}
      {view === "detailed" ? <EmphasisUnknown /> : null}
      {save.isError ? (
        <p role="alert" className="px-3 pb-3 text-sm text-destructive">
          {failureSaid(save.error)}
        </p>
      ) : null}
      {save.isPending ? (
        <p role="status" className="px-3 text-sm text-muted-foreground">
          Saving…
        </p>
      ) : null}
      {emphasis ? (
        <div className="flex justify-center px-6 pt-3 pb-6">
          <figure
            aria-label="Message list preview"
            className="flex h-16 w-full max-w-xs items-center rounded-lg border border-border bg-sidebar px-3"
          >
            {/* The row names one of the person's own Bots, with its own orb, never a fixed name. */}
            <ChannelItemContent
              participantIds={[exampleBot?.id ?? "message-list-preview"]}
              name={exampleBot?.name ?? "Your Bot"}
              title="Plan next week"
              lastMessageAt="2h"
              emphasis={emphasis}
              view={view}
            />
          </figure>
        </div>
      ) : null}
    </PageRows>
  );
}
