import { router, Stack, useLocalSearchParams } from "expo-router";
import { Button } from "heroui-native/button";
import { useCallback } from "react";
import { View } from "react-native";
import { keptReceipt } from "../src/account-deletion";
import { ApiError } from "../src/api";
import type { AccountDeletionReceipt } from "../src/api/generated/model";
import { getAccountDeletionReceipt } from "../src/api/generated/people/people";
import { authClient } from "../src/auth";
import { EmptyState, Notice, ScrollScreen, Text } from "../src/components";
import { ReceiptSections, receiptHeading } from "../src/deletion-receipt";
import { IconSearch } from "../src/icons";
import { useLoad } from "../src/use-load";
import { usePull } from "../src/use-pull";

/** A receipt as read: the receipt, or the server's sentence for one that isn't there (never was, or its 30 days are over). */
type Read = { receipt: AccountDeletionReceipt } | { missing: string };

/**
 * What deleting the account did, per system: shown right after Delete account deletes it, in place of the old "Your
 * account is deleted" alert, and by the being-deleted page once a deletion it was waiting on finishes. Nobody is
 * signed in by then, so the receipt is read as nobody, by its random id; the receipt the answer carried is shown
 * first, without asking again. It is read again when the phone comes back to the front and on a pull, never on a
 * timer. Done goes on to sign-in.
 */
export default function DeletionReceipt() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data: session } = authClient.useSession();
  const load = useCallback(async (): Promise<Read> => {
    try {
      return {
        receipt: await getAccountDeletionReceipt(id, { anonymous: true }),
      };
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 404)
        return { missing: failure.message };
      throw failure;
    }
  }, [id]);
  const read = useLoad({
    queryKey: ["accountDeletionReceipt", id],
    queryFn: load,
  });
  const pull = usePull(read.refresh);
  const receipt =
    read.data && "receipt" in read.data ? read.data.receipt : keptReceipt(id);
  const heading = receipt ? receiptHeading(receipt) : undefined;
  return (
    <ScrollScreen refreshing={pull.refreshing} onRefresh={pull.onRefresh}>
      <Stack.Screen options={{ title: "Receipt" }} />
      {receipt && heading ? (
        <>
          <View className="gap-2">
            <Text variant="title">{heading.title}</Text>
            <Text tone="muted">{heading.description}</Text>
          </View>
          {/* Reading it again failed: what was shown stays, with why it couldn't be brought up to date. */}
          <Notice message={read.error} />
          <ReceiptSections receipt={receipt} />
        </>
      ) : read.data && "missing" in read.data ? (
        <EmptyState
          icon={IconSearch}
          title="Receipt not found"
          description={read.data.missing}
        />
      ) : (
        <Notice message={read.error} />
      )}
      {/* Signed out with the account, the sign-in screen is under it. Opened while signed in, it just closes. */}
      <Button
        onPress={() =>
          router.canGoBack()
            ? router.back()
            : router.replace(session ? "/" : "/sign-in")
        }
      >
        Done
      </Button>
    </ScrollScreen>
  );
}
