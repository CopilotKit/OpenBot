/**
 * The dock in the gallery (app/gallery.tsx), on sample requests held in the query cache as if the server had sent
 * them, so every view can be opened by hand: the card, the pager, the list, folded, and a reply. Each sample is a
 * Bot's main chat whose requests come from subthreads its Bot drives, as in the design's captures, so Take over shows
 * beside Later.
 */
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type {
  BotRequest,
  ConversationResponse,
  ConversationSummary,
} from "../api/generated/model";
import { queries } from "../queries";
import { RequestDockShown } from "./request-dock";

export function GalleryDock({
  sample,
  requests,
}: {
  /** Keeps each sample's dock apart. */
  sample: string;
  requests: BotRequest[];
}) {
  const client = useQueryClient();
  // A main chat lists its Bot's whole work (no conversation in the key): each sample is a Bot of its own.
  const botId = `gallery-bot-${sample}`;
  const conversationId = `gallery-${sample}`;
  // Held before the dock reads them, and never read from the server.
  useState(() => {
    const hold = (queryKey: readonly unknown[], data: unknown) => {
      client.setQueryDefaults(queryKey, {
        staleTime: Number.POSITIVE_INFINITY,
      });
      client.setQueryData(queryKey, data);
    };
    hold(queries.openRequests(botId, null).queryKey, requests);
    hold(queries.conversation(conversationId).queryKey, {
      conversation: {
        id: conversationId,
        main: true,
        originConversationId: null,
        driver: "person",
      },
    } as unknown as ConversationResponse);
    hold(
      queries.mainChatSubthreads(conversationId).queryKey,
      [...new Set(requests.map((request) => request.conversationId))].map(
        (id) =>
          ({
            id,
            originConversationId: conversationId,
            driver: "bot",
          }) as unknown as ConversationSummary,
      ),
    );
    return null;
  });
  return (
    <RequestDockShown
      botId={botId}
      conversationId={conversationId}
      isMain
      onOpenConversation={() => {}}
    />
  );
}
