import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { setWhenNobodyNamedMutationOptions } from "@/lib/channels/mutations";
import { channelQueryOptions } from "@/lib/channels/queries";
import { failureSaid } from "@/lib/load-failure";

/**
 * Who answers a shared conversation's message that names no Bot: nobody (where every conversation
 * starts), or a Bot OpenBot picks from the ones in it. The person who started it chooses; everyone
 * else sees the choice.
 */

export type WhenNobodyNamed = "nobody" | "openbot-picks";

const CHOICES: Record<WhenNobodyNamed, string> = {
  nobody: "Nobody answers",
  "openbot-picks": "OpenBot picks who answers",
};

/** The choice a conversation says, where anything this app doesn't know reads as nobody. */
export function whenNobodyNamedOf(value: string | undefined): WhenNobodyNamed {
  return value === "openbot-picks" ? "openbot-picks" : "nobody";
}

/** What the empty transcript says, so people know what a message naming nobody does. */
export function emptySharedSentence(choice: WhenNobodyNamed): string {
  return choice === "openbot-picks"
    ? "Say something to everyone here. OpenBot picks a Bot to answer when you name none."
    : "Say something to everyone here. Name a Bot with @ to ask it.";
}

export function WhenNobodyNamedRow({
  channelId,
  canChange,
}: {
  channelId: string;
  /** The person who started the conversation. */
  canChange: boolean;
}) {
  const queryClient = useQueryClient();
  const choice = whenNobodyNamedOf(
    useQuery(channelQueryOptions(channelId)).data?.whenNobodyNamed,
  );
  const change = useMutation(setWhenNobodyNamedMutationOptions(queryClient));
  return (
    <div className="grid gap-2">
      <Item size="sm" variant="muted">
        <ItemContent>
          <ItemTitle>When nobody is named</ItemTitle>
          <ItemDescription>
            {canChange
              ? "Choose what happens to a message that names no Bot."
              : "The person who started this conversation chooses."}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          {canChange ? (
            <Select
              disabled={change.isPending}
              onValueChange={(value) => {
                if (value === "nobody" || value === "openbot-picks")
                  change.mutate({ channelId, whenNobodyNamed: value });
              }}
              value={choice}
            >
              <SelectTrigger aria-label="When nobody is named">
                <SelectValue>{CHOICES[choice]}</SelectValue>
              </SelectTrigger>
              <SelectContent align="end" alignItemWithTrigger={false} sticky>
                {(Object.keys(CHOICES) as WhenNobodyNamed[]).map((one) => (
                  <SelectItem key={one} value={one}>
                    {CHOICES[one]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <span className="text-sm">{CHOICES[choice]}</span>
          )}
        </ItemActions>
      </Item>
      {change.error ? (
        <p className="text-destructive text-sm" role="alert">
          {failureSaid(change.error)}
        </p>
      ) : null}
    </div>
  );
}
