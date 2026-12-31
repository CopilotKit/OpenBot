import { View } from "react-native";
import { Icon, Text } from "../components";
import { IconFile } from "../icons";

/**
 * The files on a person's message in a shared conversation: the design's `.messageFile`, one row each, its glyph, its
 * name at 540 and its size under it in 12px muted, on the page's paper, 315 wide at most. The phone has no file viewer
 * yet, so a row is read, not opened.
 */
export function MessageFiles({
  files,
}: {
  files: readonly { id: string; name: string; size: string }[];
}) {
  if (!files.length) return null;
  return (
    <View style={{ gap: 5 }}>
      {files.map((file) => (
        <View
          key={file.id}
          accessible
          accessibilityLabel={
            file.size ? `${file.name}, ${file.size}` : file.name
          }
          className="flex-row items-center rounded-[3px] bg-surface"
          style={{
            gap: 9,
            paddingHorizontal: 12,
            paddingVertical: 10,
            maxWidth: 315,
            minHeight: 44,
          }}
        >
          <Icon icon={IconFile} size={19} color="accent-muted" />
          <View className="min-w-0 flex-1">
            <Text
              numberOfLines={2}
              className="font-medium"
              style={{ fontSize: 13, lineHeight: 18 }}
            >
              {file.name}
            </Text>
            {file.size ? (
              <Text
                className="text-muted"
                style={{ fontSize: 12, lineHeight: 16 }}
              >
                {file.size}
              </Text>
            ) : null}
          </View>
        </View>
      ))}
    </View>
  );
}
