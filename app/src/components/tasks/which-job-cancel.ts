import { useMutation } from "@tanstack/react-query";
import { putWordsBack } from "@/components/channels/composer/put-back";
import { organizationSignal } from "@/lib/organizations/current";
import { dismissQuestionRequestMutationOptions } from "@/lib/requests/mutations";
import { noteCancelledHere } from "@/lib/requests/which-job";
import { queryClient } from "@/query-client";

/**
 * Cancel on "Which task?", in the conversation's card or in the dock: the question is put down
 * (dismissQuestion), nothing goes to any task, and the person's words go back in the message box of
 * the conversation they wrote them in, in this tab only, for editing (`putWordsBack`), as the design's
 * "Cancel selection" keeps the instruction.
 */
export function useCancelWhichJob(conversationId: string) {
  const visit = organizationSignal();
  return useMutation({
    ...dismissQuestionRequestMutationOptions(queryClient),
    onSuccess: (_done, { request, words }) => {
      if (visit.aborted) return;
      noteCancelledHere(request.source.id);
      putWordsBack(request.conversationId ?? conversationId, words);
    },
  });
}
