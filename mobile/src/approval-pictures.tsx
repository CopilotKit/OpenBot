import { useEffect, useState } from "react";
import { Image, Modal, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ME, ORGANIZATION_ID } from "./api";
import { getGetApprovalPictureUrl } from "./api/generated/approvals/approvals";
import type { ApprovalPicture } from "./api/generated/model";
import { signedInPicture } from "./api/request";
import { Icon, IconButton, Text } from "./components";
import { IconPhoto, IconX } from "./icons";

/**
 * The screenshots a waiting request would send, on its card, as the web card shows them
 * (app/src/components/approvals/approval-pictures.tsx): the width of the card, and the whole screen on a tap, where
 * they zoom (on an iPhone; Android shows them whole). The server holds them only while the request waits, and only its
 * own person can read them. The phone holds them in memory only (`signedInPicture`).
 */
export function ApprovalPictures({
  approvalId,
  pictures,
}: {
  approvalId: string;
  pictures: readonly ApprovalPicture[] | undefined;
}) {
  if (!pictures?.length) return null;
  return (
    <View className="gap-2">
      {pictures.map((picture) => (
        <Picture key={picture.id} approvalId={approvalId} picture={picture} />
      ))}
    </View>
  );
}

function Picture({
  approvalId,
  picture,
}: {
  approvalId: string;
  picture: ApprovalPicture;
}) {
  const insets = useSafeAreaInsets();
  const [source, setSource] = useState<{ uri: string }>();
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let left = false;
    signedInPicture(
      getGetApprovalPictureUrl(ORGANIZATION_ID, ME, approvalId, picture.id),
    ).then(
      (uri) => {
        if (!left) setSource({ uri });
      },
      () => {
        if (!left) setFailed(true);
      },
    );
    return () => {
      left = true;
    };
  }, [approvalId, picture.id]);
  if (failed)
    return (
      <View className="flex-row items-center gap-2 rounded-lg bg-muted px-3 py-2">
        <Icon icon={IconPhoto} size={16} color="accent-muted" />
        <Text tone="muted" className="flex-1 text-sm leading-5">
          {`Couldn't load ${picture.name}. Try again in a moment.`}
        </Text>
      </View>
    );
  // The picture's own shape, which a class can't say; a tall one is cut to the card and whole when opened.
  const aspectRatio = Math.max(picture.width / picture.height, 0.8);
  return (
    <>
      <Pressable
        accessibilityRole="imagebutton"
        accessibilityLabel={`Open ${picture.name}`}
        onPress={() => setOpen(true)}
        className="w-full overflow-hidden rounded-lg border border-border bg-fill"
        style={{ aspectRatio }}
      >
        {source ? (
          <Image
            source={source}
            resizeMode="contain"
            className="h-full w-full"
            accessibilityIgnoresInvertColors
            onError={() => setFailed(true)}
          />
        ) : null}
      </Pressable>
      <Modal
        visible={open}
        animationType="fade"
        onRequestClose={() => setOpen(false)}
      >
        <View
          className="flex-1 bg-background"
          style={{ paddingTop: insets.top, paddingBottom: insets.bottom }}
        >
          <View className="flex-row justify-end px-2">
            <IconButton
              icon={IconX}
              label="Close"
              onPress={() => setOpen(false)}
            />
          </View>
          <ScrollView
            maximumZoomScale={4}
            contentContainerClassName="flex-1"
            centerContent
          >
            <Image
              source={source}
              resizeMode="contain"
              className="h-full w-full"
              accessibilityLabel={picture.name}
              accessibilityIgnoresInvertColors
            />
          </ScrollView>
        </View>
      </Modal>
    </>
  );
}
