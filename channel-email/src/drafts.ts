/**
 * Outbound draft queue. Default send mode is draft: nothing leaves the
 * mailbox until the owner approves (or sendMode is auto).
 */

export type OutboundDraft = {
  id: string;
  to: string;
  subject: string;
  text: string;
  inReplyTo?: string;
  references?: string;
  threadId?: string;
  attachments?: { filename: string; mimeType: string; bytes: Uint8Array }[];
  createdAt: number;
};

export type SendMode = "draft" | "auto";

export function createDraftQueue() {
  const drafts = new Map<string, OutboundDraft>();

  return {
    enqueue(draft: Omit<OutboundDraft, "id" | "createdAt"> & { id?: string }) {
      const id = draft.id ?? crypto.randomUUID();
      const row: OutboundDraft = {
        ...draft,
        id,
        createdAt: Date.now(),
      };
      drafts.set(id, row);
      return row;
    },
    get(id: string) {
      return drafts.get(id);
    },
    take(id: string) {
      const row = drafts.get(id);
      if (row) drafts.delete(id);
      return row;
    },
    list() {
      return [...drafts.values()].sort((a, b) => a.createdAt - b.createdAt);
    },
    size() {
      return drafts.size;
    },
  };
}
