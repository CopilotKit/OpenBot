import { Button } from "heroui-native/button";
import { Fragment, type ReactNode } from "react";
import { Linking, Pressable, View } from "react-native";
import { serverUrl } from "../auth";
import { EmptyState, Icon, Text } from "../components";
import { IconChevronRight, IconExternalLink, type TablerIcon } from "../icons";
import { webPage } from "./model";

/*
 * Account access's rows in the new design: the design's phone settings rows (prototype `.setItem` at a phone's width),
 * drawn natively, as Account's own rows are (src/account/account-list.tsx). Rows run to the screen's edges, 21 points
 * in; each is at least 49 points tall at 15 points, its glyph 17 points with 11 between glyph and name; what it is set
 * to sits at its end at 13 points, muted, before the chevron; a hairline divides one row from the next, inside the
 * edges.
 */

/** One row of Account access's lists: its glyph, its name, a line under it, what sits at its end, and what it opens. */
export function AccessRow({
  icon,
  title,
  description,
  value,
  onPress,
  chevron = Boolean(onPress),
  endIcon,
  tone = "default",
  disabled,
  accessibilityLabel,
}: {
  icon?: TablerIcon;
  title: string;
  description?: string;
  /** At the row's end, muted: a count, or what pressing it does ("Sign out"). */
  value?: string;
  onPress?: () => void;
  chevron?: boolean;
  /** In place of the chevron, where the row opens something other than a screen here (the phone's browser). */
  endIcon?: TablerIcon;
  tone?: "default" | "danger";
  disabled?: boolean;
  accessibilityLabel?: string;
}) {
  const danger = tone === "danger";
  const content = (
    <View className="min-h-[49px] flex-row items-center gap-[11px] px-[21px] py-[13px]">
      {icon ? (
        <Icon
          icon={icon}
          size={17}
          strokeWidth={1.75}
          color={danger ? "accent-danger" : "accent-muted"}
        />
      ) : null}
      <View className="flex-1 gap-0.5">
        <Text
          tone={danger ? "danger" : "default"}
          numberOfLines={1}
          className="text-[15px] leading-[22px] tracking-[-0.2px]"
        >
          {title}
        </Text>
        {description ? (
          <Text tone="muted" className="text-[13px] leading-[19px]">
            {description}
          </Text>
        ) : null}
      </View>
      {value ? (
        <Text
          tone={danger ? "danger" : "muted"}
          numberOfLines={1}
          className="max-w-[48%] text-right text-[13px] tabular-nums leading-[19px]"
        >
          {value}
        </Text>
      ) : null}
      {endIcon ? (
        <Icon icon={endIcon} size={15} color="accent-muted" />
      ) : chevron ? (
        <Icon icon={IconChevronRight} size={15} color="accent-muted" />
      ) : null}
    </View>
  );
  if (!onPress) return content;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        accessibilityLabel ?? (value ? `${title}, ${value}` : title)
      }
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      className="active:bg-fill"
    >
      {content}
    </Pressable>
  );
}

/** Account access's rows, with the design's hairline between one and the next, inside the screen's edges. */
export function AccessRows({ children }: { children: ReactNode[] }) {
  const rows = children.filter(Boolean);
  return (
    <View>
      {rows.map((row, index) => (
        // Rows are drawn in a fixed order and never move, so their place is their key.
        // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list
        <Fragment key={index}>
          {index > 0 ? <View className="mx-[21px] h-px bg-border" /> : null}
          {row}
        </Fragment>
      ))}
    </View>
  );
}

/**
 * Where only OpenBot in a browser may do something (the API refuses the phone's sign-in, as it refuses OpenBot
 * Desktop's, or a key would be shown here once), the web app's own sentence, and Open in browser, which opens that
 * page of the OpenBot this phone is signed in to in the phone's browser. Never a dead row: the button does it there.
 */
export function BrowserHandoff({
  icon,
  title,
  description,
  path,
}: {
  icon: TablerIcon;
  title: string;
  description: string;
  path: string;
}) {
  return (
    <EmptyState
      icon={icon}
      title={title}
      description={description}
      action={<OpenInBrowser path={path} />}
    />
  );
}

/** Open in browser: the web app's page at `path`, on the OpenBot this phone is signed in to. */
export function OpenInBrowser({ path }: { path: string }) {
  return (
    <Button
      size="sm"
      variant="secondary"
      accessibilityHint="Opens in your browser"
      onPress={() =>
        void Linking.openURL(webPage(serverUrl, path)).catch(() => {})
      }
    >
      <Icon icon={IconExternalLink} size={16} />
      <Button.Label>Open in browser</Button.Label>
    </Button>
  );
}
