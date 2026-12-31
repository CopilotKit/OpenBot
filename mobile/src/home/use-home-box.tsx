/**
 * WHAT HOME'S MESSAGE BOX HOLDS BESIDE ITS WORDS: the files picked for the message and the Bots tagged in it, the
 * buttons that add them and the line and chips that show them (./home-box-tools.tsx), and what a try again of the same
 * message must find (the subthread a tag started, the conversation made, the files already held), for app/home.tsx.
 *
 * The files stay on the phone until Send, which holds them in the conversation the message goes to (../home-send.ts):
 * Home has no conversation until then, and a tag or another Bot can change which it is.
 */
import * as Crypto from "expo-crypto";
import { type ReactNode, useState } from "react";
import { ORGANIZATION_ID } from "../api";
import { deleteAttachment } from "../api/generated/conversations/conversations";
import type { AttachFrom } from "../components/composer";
import type { ChipBot } from "../components/composer-parts";
import type { HeldFile } from "../hold-files";
import { sendScope } from "../main-chat/send-scope";
import { pickFiles } from "../pick-files";
import { homeBoxOffers, homeTags } from "./home-box";
import { HomeBoxDraft, HomeBoxTools } from "./home-box-tools";

export type HomeBox = {
  /** The scope line and chips, over the text. */
  draft: ReactNode;
  /** +, @ and the microphone, between the Bot and Send. */
  tools: ReactNode;
  /** The Bots tagged, without the picked one. */
  tagged: readonly string[];
  files: readonly HeldFile[];
  /** A pick the phone refused (too many files, the picker failed). */
  error: string;
  /** What a send of this message hands sendFromHome, so a try again finds what the first made. */
  attempt: (botId: string) => {
    startKey: string;
    made?: string;
    onMade: (conversationId: string) => void;
    onHeld: (files: HeldFile[]) => void;
  };
  /** The message went: the box starts again. */
  sent: () => void;
};

export function useHomeBox({
  mainConversations,
  attaching,
  choices,
  picked,
  sending,
  disabled,
  onSpeak,
}: {
  mainConversations: boolean;
  /** This OpenBot sends a message's held files with it (held-files.ts `attachingOffered`). */
  attaching: boolean;
  /** The person's Bots, as Home's picker lists them. */
  choices: readonly ChipBot[];
  picked: string | null | undefined;
  sending: boolean;
  disabled: boolean;
  /** Where the phone can take a spoken message: the chat's own switch. */
  onSpeak?: () => void;
}): HomeBox {
  const offers = homeBoxOffers({ mainConversations, attaching });
  const [files, setFiles] = useState<HeldFile[]>([]);
  const [chosen, setChosen] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [made, setMade] = useState<{ botId: string; id: string } | null>(null);
  const [start, setStart] = useState<{ on: string; key: string } | null>(
    null,
  );

  // Picking a Bot that was tagged takes its tag off, for good: it's the Bot the message goes to now.
  const [pickedFor, setPickedFor] = useState(picked);
  if (pickedFor !== picked) {
    setPickedFor(picked);
    if (picked && chosen.includes(picked))
      setChosen(chosen.filter((one) => one !== picked));
  }
  const tagged = offers.tag ? homeTags(chosen, picked) : [];
  const byId = new Map(choices.map((bot) => [bot.id, bot]));
  const scope = picked
    ? sendScope({ kind: "main", lead: picked }, tagged)
    : null;
  const taggable = choices.filter(
    (bot) => bot.id !== picked && !tagged.includes(bot.id),
  );
  const locked = disabled || sending;

  async function attach(from: AttachFrom) {
    setError("");
    try {
      const picks = await pickFiles(from, files.length);
      setFiles((now) => [...now, ...picks]);
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Couldn't open your files. Try again.",
      );
    }
  }

  function remove(key: string) {
    const file = files.find((one) => one.key === key);
    setFiles((now) => now.filter((one) => one.key !== key));
    // Held by an earlier try that didn't send: let it go, or it rides on the next message there.
    if (file?.held)
      void deleteAttachment(ORGANIZATION_ID, file.held.id).catch(() => {});
  }

  return {
    draft: (
      <HomeBoxDraft
        scope={scope}
        bots={byId}
        tagged={tagged.flatMap((id) => byId.get(id) ?? [])}
        onUntag={(botId) =>
          setChosen((now) => now.filter((one) => one !== botId))
        }
        files={files.map((file) => ({
          key: file.key,
          name: file.name,
          image: file.image,
          ...(file.image ? { preview: file.uri } : {}),
          // While it sends, a file not held yet is on its way up.
          uploading: sending && !file.held,
        }))}
        {...(sending ? {} : { onRemoveFile: remove })}
      />
    ),
    tools: (
      <HomeBoxTools
        {...(offers.attach ? { onAttach: (from) => void attach(from) } : {})}
        {...(offers.tag
          ? {
              tag: {
                bots: taggable,
                onTag: (botId: string) =>
                  setChosen((now) =>
                    now.includes(botId) ? now : [...now, botId],
                  ),
              },
            }
          : {})}
        {...(onSpeak ? { onSpeak } : {})}
        disabled={locked}
      />
    ),
    tagged,
    files,
    error,
    attempt: (botId) => {
      // One key per Bot and its tags: the same subthread for a try again, a new one once either changes.
      const on = [botId, ...tagged].join(",");
      let key = start?.on === on ? start.key : "";
      if (!key) {
        key = Crypto.randomUUID();
        setStart({ on, key });
      }
      return {
        startKey: key,
        ...(made?.botId === botId ? { made: made.id } : {}),
        onMade: (id) => setMade({ botId, id }),
        onHeld: setFiles,
      };
    },
    sent: () => {
      setFiles([]);
      setChosen([]);
      setError("");
      setMade(null);
      setStart(null);
    },
  };
}
