import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import {
  deleteReviewerGuidance,
  replaceReviewerGuidance,
} from "@/lib/api/generated/reviewer-guidance/reviewer-guidance";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { inBackground } from "@/lib/in-background";
import { reviewerGuidanceKeys } from "./queries";

const FALLBACK = "The guidance for auto-review couldn't be saved.";

/**
 * The guidance in force as the server answered it, at once, so the screen says what is saved when
 * the server has saved it; then everything about guidance is read again behind the screen.
 */
const savedGuidance = (queryClient: QueryClient, guidance: string | null) => {
  queryClient.setQueryData<string | null>(reviewerGuidanceKeys.saved, guidance);
  inBackground(
    queryClient.invalidateQueries({ queryKey: reviewerGuidanceKeys.all }),
  );
};

/**
 * Save the guidance. The server reads the words again and refuses them, saying why, unless they still
 * read as guidance; then it records the save on the trail with the words and the reading.
 */
export const saveReviewerGuidanceMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: (text: string) =>
      replaceReviewerGuidance(
        organizationId(),
        { text },
        { "Idempotency-Key": idempotencyKey() },
        { fallback: FALLBACK },
      ),
    onSuccess: (saved) => savedGuidance(queryClient, saved.guidance),
  });

/** Remove the guidance, so the reviewer reads only its own instructions again. Recorded on the trail. */
export const removeReviewerGuidanceMutationOptions = (
  queryClient: QueryClient,
) =>
  mutationOptions({
    mutationFn: () =>
      deleteReviewerGuidance(
        organizationId(),
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "The guidance for auto-review couldn't be removed." },
      ),
    onSuccess: () => savedGuidance(queryClient, null),
  });
