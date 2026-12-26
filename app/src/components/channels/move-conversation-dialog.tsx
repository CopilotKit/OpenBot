import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { BotTypeahead } from "@/components/agents/bot-typeahead";
import { ChannelAvatar } from "@/components/channels/avatar";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { botsByIdQueryOptions } from "@/lib/agents/queries";
import { changeChannelBotMutationOptions } from "@/lib/channels/mutations";
import { failureSaid } from "@/lib/load-failure";
import { useOnePress } from "@/lib/one-press";

/**
 * Move to…: a conversation and everything said in it, moved to another Bot.
 *
 * Where the leaders put it (searched 8 Dec 2026): ChatGPT's chat menu has Move to project, and
 * Claude's has Add to project, which opens a Move chat modal to search for the project and pick it.
 * The chat then takes on that project's instructions and files. Here the conversation's menu (the
 * row's right-click menu in the list, and This conversation beside it) opens this dialog, the same
 * search of the person's Bots the composer's switcher has, and picking a Bot moves it at once, as
 * picking a project does in both. The Bot chosen gets the whole conversation as its own history
 * (updateConversation's botId), and answers from then on with its own instructions, connectors and memory.
 * A Bot connected over AG-UI is moved to exactly as a built-in one is.
 *
 * Its routines go with it, as ChatGPT ties a scheduled task to its chat. The first Bot's proactive
 * checks and goals are its own work and stay with it, as its memory does: the server points them at
 * the person's conversation with that Bot.
 *
 * A dialog, like Rename and Delete beside it in the same menu, so the list stays where it was while
 * the Bot is picked.
 */
export function MoveConversationDialog({
  channelId,
  botId,
  busy = false,
  open,
  onOpenChange,
}: {
  channelId: string;
  /** The Bot it has now. */
  botId: string;
  /** Whether a Bot is still working in it: it moves once that's done. */
  busy?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  // Read by id: a Bot the person hid is left out of their list, and still carries its conversations.
  const bot = useQuery({
    ...botsByIdQueryOptions([botId]),
    enabled: open,
    select: (bots) => bots.find((one) => one.id === botId),
  }).data;
  const move = useMutation(changeChannelBotMutationOptions(queryClient));
  const { reset } = move;
  /*
   * One move at a time: a Bot picked again, or a second Bot picked, before the first move has
   * answered is not sent. The same move pressed again goes with the same key.
   */
  const once = useOnePress();
  const name = bot?.name ?? "This Bot";

  // A refusal from the last opening is not news about this one.
  useEffect(() => {
    if (open) reset();
  }, [open, reset]);

  return (
    <Dialog
      onOpenChange={(next) => {
        if (move.isPending) return;
        onOpenChange(next);
      }}
      open={open}
    >
      <DialogContent data-slot="move-conversation">
        <DialogHeader>
          <DialogTitle>Move conversation</DialogTitle>
          <DialogDescription>
            The Bot you choose gets everything said so far. It answers from now
            on with its own instructions, connectors and memory. Routines set in
            this conversation go with it. {bot?.name ?? "The Bot it has now"}{" "}
            keeps its own memory, proactive checks and goals.
          </DialogDescription>
        </DialogHeader>
        {/* 4px less margin and 4px of padding: the body scrolls, and the search box's focus ring would be cut. */}
        <DialogBody className="mt-3 flex flex-col gap-3 py-1">
          {busy ? (
            <p className="text-muted-foreground text-sm" role="status">
              {name} is still working here. Move the conversation once it's
              done, or stop it first.
            </p>
          ) : (
            <BotTypeahead
              autoFocus
              avatar={(one) => (
                <ChannelAvatar participantIds={[one.id]} size={20} />
              )}
              chooseWord="Move"
              label="Bots to move it to"
              name="Search your Bots"
              onChoose={(one) => {
                if (one.id === botId || move.isPending) return;
                once.press((done) =>
                  move.mutate(
                    {
                      channelId,
                      botId: one.id,
                      key: once.keyFor(
                        `${channelId}\u001f${botId}\u001f${one.id}`,
                      ),
                    },
                    {
                      onSuccess: () => onOpenChange(false),
                      onSettled: (_moved, error) => {
                        once.answered(error);
                        done();
                      },
                    },
                  ),
                );
              }}
              unavailable={(one) => (one.id === botId ? "Current" : null)}
              variant="inline"
            />
          )}
          {move.isPending ? (
            <p className="text-muted-foreground text-sm" role="status">
              Moving the conversation…
            </p>
          ) : null}
          {move.error ? (
            <p className="text-destructive text-sm" role="alert">
              {failureSaid(move.error)}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-3">
          <Button
            disabled={move.isPending}
            onClick={() => onOpenChange(false)}
            size="sm"
            variant="ghost"
          >
            Cancel
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
