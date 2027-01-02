import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import {
  IconThumbDown,
  IconThumbUp,
  IconThumbUpFilled,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { failureSaid } from "@/lib/load-failure";
import {
  feedbackMutationOptions,
  NOT_USEFUL_REASONS,
  type NotUsefulReason,
  type ProactiveSuggestion,
} from "@/lib/proactive";
import { queryClient } from "@/query-client";

/** The longest "in your own words", as the API counts it. */
const OWN_WORDS_MAX = 280;

/** One item's Useful or Not useful request. */
export function useItemFeedback() {
  return useMutation(feedbackMutationOptions(queryClient));
}

/**
 * Useful and Not useful on one thing a Bot raised, the way ChatGPT and Claude take feedback on an
 * answer: a thumb up is one press, and a thumb down opens a few reasons to pick from and a line for
 * the person's own words, all of them optional. Each answer becomes a line in what the Bot has
 * learned for this person, which its next check-ins read. Not useful also hides the item.
 */
export function ItemFeedback({
  suggestion,
  give,
  disabled = false,
  inWords = false,
}: {
  /** Say Useful and Not useful in words rather than thumbs, as a page of its own does (Inbox). */
  inWords?: boolean;
  /** The item: its id, the Bot whose note the answer goes into, and what the person said before. */
  suggestion: Pick<ProactiveSuggestion, "id" | "botId" | "feedback">;
  /** The row's request for this item's feedback, so the row can say when Useful fails. */
  give: ReturnType<typeof useItemFeedback>;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [reasons, setReasons] = useState<NotUsefulReason[]>([]);
  const [ownWords, setOwnWords] = useState("");
  // This item's own Useful press, while it is in flight or once the server answered it.
  const mine = give.variables?.id === suggestion.id ? give : null;
  const sending =
    mine?.isPending === true && mine.variables?.feedback.verdict === "useful";
  const answered = mine?.isSuccess ? mine.data?.checkInItem.feedback : null;
  // Filled the moment it is pressed, as ChatGPT's thumb is, and kept from what the server saved, so
  // a reload shows it too. A press that fails goes back to an outline, and the row says why.
  const useful =
    sending || (answered ?? suggestion.feedback)?.verdict === "useful";
  const busy = disabled || give.isPending;

  const toggle = (reason: NotUsefulReason) =>
    setReasons((picked) =>
      picked.includes(reason)
        ? picked.filter((value) => value !== reason)
        : [...picked, reason],
    );

  const sendNotUseful = () =>
    give.mutate(
      {
        id: suggestion.id,
        botId: suggestion.botId,
        feedback: {
          verdict: "not_useful",
          ...(reasons.length ? { reasons } : {}),
          ...(ownWords.trim() ? { ownWords: ownWords.trim() } : {}),
        },
      },
      { onSuccess: () => setOpen(false) },
    );

  return (
    <>
      <Button
        aria-label="Useful"
        aria-pressed={useful}
        disabled={busy}
        onClick={() =>
          give.mutate({
            id: suggestion.id,
            botId: suggestion.botId,
            feedback: { verdict: "useful" },
          })
        }
        size={inWords ? "sm" : "icon-sm"}
        title={useful ? "You said this was useful" : "Useful"}
        variant="ghost"
      >
        {/* Said once, the thumb stays filled, so the row shows what the person told the Bot. In
            words, the pressed state (aria-pressed) carries it, and the page's style shows it. */}
        {inWords ? "Useful" : useful ? <IconThumbUpFilled /> : <IconThumbUp />}
      </Button>
      <Popover onOpenChange={setOpen} open={open}>
        <PopoverTrigger
          aria-label="Not useful"
          disabled={busy}
          render={
            <Button
              size={inWords ? "sm" : "icon-sm"}
              title="Not useful"
              variant="ghost"
            />
          }
        >
          {inWords ? "Not useful" : <IconThumbDown />}
        </PopoverTrigger>
        <PopoverContent
          align="end"
          className="w-80 max-w-[calc(100vw-2rem)]"
          collisionPadding={16}
        >
          <PopoverHeader>
            <PopoverTitle>Why wasn't it useful?</PopoverTitle>
            <PopoverDescription>
              Pick any that fit. The Bot keeps this in mind for next time.
            </PopoverDescription>
          </PopoverHeader>
          <fieldset className="flex flex-wrap gap-1.5">
            <legend className="sr-only">Reasons</legend>
            {NOT_USEFUL_REASONS.map((reason) => {
              const picked = reasons.includes(reason.value);
              return (
                <Button
                  aria-pressed={picked}
                  className="rounded-full"
                  key={reason.value}
                  onClick={() => toggle(reason.value)}
                  size="xs"
                  // A picked reason is filled, so it reads as chosen in light and in dark alike.
                  variant={picked ? "default" : "outline"}
                >
                  {reason.label}
                </Button>
              );
            })}
          </fieldset>
          <Input
            aria-label="In your own words"
            maxLength={OWN_WORDS_MAX}
            onChange={(event) => setOwnWords(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                sendNotUseful();
              }
            }}
            placeholder="In your own words (optional)"
            value={ownWords}
          />
          {give.error && give.variables?.feedback.verdict === "not_useful" ? (
            <p className="text-destructive text-xs" role="alert">
              {failureSaid(give.error)}
            </p>
          ) : null}
          <div className="flex justify-end">
            <Button disabled={give.isPending} onClick={sendNotUseful} size="sm">
              {give.isPending ? "Sending…" : "Not useful"}
            </Button>
          </div>
        </PopoverContent>
      </Popover>
    </>
  );
}
