/**
 * What deleting an account did, per system, as the phone draws it: each line under what became of it (deleted, kept
 * without your name, kept and why, still being deleted, not deleted, or something this app doesn't know yet), in the
 * server's own words, then how to keep it: its address, which opens in any browser with no sign-in until it expires.
 *
 * Drawn the same on the receipt screen (app/deletion-receipt.tsx) and on the being-deleted page while a deletion is
 * still finishing (./deletion-gate.tsx). The web app draws the same groups (app/src/components/settings/
 * deletion-receipt.tsx).
 */
import { Linking, Share, View } from "react-native";
import {
  receiptAddress,
  receiptFinished,
  receiptGroups,
} from "./account-deletion";
import type { AccountDeletionReceipt } from "./api/generated/model";
import { serverUrl } from "./auth";
import { Row, Rows, Section, Text } from "./components";
import { IconLink, IconWorld } from "./icons";

export type { AccountDeletionReceipt };

/** A date in the person's own words: "6 Dec 2026". */
function onDate(at: string): string {
  return new Date(at).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

/** The heading and the sentence under it, for the top of a receipt. */
export function receiptHeading(receipt: AccountDeletionReceipt): {
  title: string;
  description: string;
} {
  return receiptFinished(receipt)
    ? {
        title: "Your account is deleted",
        description: `Deleted on ${onDate(receipt.finishedAt ?? receipt.startedAt)}. Here's what happened to everything OpenBot held about you.`,
      }
    : {
        title: "Your account is being deleted",
        description:
          "Some of it is done and some is still being deleted. OpenBot finishes it by itself.",
      };
}

/** The receipt's lines under their headings, and how to keep it. */
export function ReceiptSections({
  receipt,
}: {
  receipt: AccountDeletionReceipt;
}) {
  const address = receiptAddress(serverUrl, receipt.id);
  return (
    <View className="gap-6">
      {receiptGroups(receipt).map((group) => (
        <Section
          key={group.kind}
          title={`${group.title} · ${group.systems.length}`}
        >
          <Text tone="muted" className="px-1 text-sm leading-5">
            {group.description}
          </Text>
          <Rows iconless>
            {group.systems.map((system) => (
              <Row
                key={`${system.system}:${system.name}`}
                title={system.name}
                description={system.detail}
                wrap
              />
            ))}
          </Rows>
        </Section>
      ))}
      <Section title="Keep this receipt">
        <Text tone="muted" className="px-1 text-sm leading-5">
          {receipt.expiresAt
            ? `You can open this receipt again until ${onDate(receipt.expiresAt)}, in any browser, without signing in.`
            : "You can open this receipt again for 30 days after your account is deleted, in any browser, without signing in."}
        </Text>
        <Rows>
          <Row
            icon={IconLink}
            title="Share link"
            description={address}
            chevron={false}
            onPress={() => void Share.share({ message: address, url: address })}
          />
          <Row
            icon={IconWorld}
            title="Open in browser"
            chevron={false}
            onPress={() => void Linking.openURL(address)}
          />
        </Rows>
      </Section>
    </View>
  );
}
