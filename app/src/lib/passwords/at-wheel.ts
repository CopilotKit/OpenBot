import type { ComputerControlState } from "@openbot/shared/computer-control";
import { useQuery } from "@tanstack/react-query";
import { queryClient } from "@/query-client";
import {
  pendingSignInRequestsQueryOptions,
  type SignInRequest,
} from "./queries";

/**
 * The sign-in the person is holding the Bot's browser for: one they took over, whose request for the wheel is the
 * one they hold. Handing that wheel back is them saying they are signed in (the server finishes the sign-in on the
 * hand-back, `handedBack`), so the screen they are working in says "I've signed in" where it would say "Hand back",
 * and nobody has to find the dialog they came from to press it.
 *
 * Read only while the person holds the wheel for a request, from the open sign-ins list every view shares.
 */
export function useSignInAtWheel(
  control: ComputerControlState | null,
  holding: boolean,
): SignInRequest | undefined {
  const requestId = holding ? control?.request?.id : undefined;
  // The app's one client, passed rather than found through a provider: the wheel is drawn in places without one.
  const signIns = useQuery(
    { ...pendingSignInRequestsQueryOptions(), enabled: Boolean(requestId) },
    queryClient,
  );
  if (!requestId) return undefined;
  return signIns.data?.find(
    (request) =>
      request?.status === "taken_over" &&
      request.controlRequestId === requestId,
  );
}
