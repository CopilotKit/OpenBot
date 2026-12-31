import { Button } from "heroui-native/button";
import { FieldError } from "heroui-native/field-error";
import { Input } from "heroui-native/input";
import { Label } from "heroui-native/label";
import { TextField } from "heroui-native/text-field";
import { useEffect, useState } from "react";
import { Modal, Platform, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { BotGroup, BotOrder } from "../api/generated/model";
import { BotOrb, cn, Icon, Notice, Text } from "../components";
import { IconCheck } from "../icons";
import type { RowBot } from "./bot-row";
import { GROUP_NAME_MAX, groupNameProblem, membershipNote } from "./rail-order";
import type { GroupRefusal } from "./use-order-actions";

/** What the sheet is open for: a new group (with the Bots it starts with), or one to edit. */
export type GroupSheetFor =
  | { kind: "new"; botIds: string[] }
  | { kind: "edit"; group: BotGroup };

/**
 * The sheet that makes or edits a group, without dragging (the handoff's phone "group" scene, and its editor): the
 * header's folder action, a Bot's Move to group > New group, and a group's Edit group open it. A name (1 to 48, never
 * one the person already has: the same name in another case or spacing counts), the Bots it holds as a list to tick,
 * each saying the group it moves from, and "Only visible to you". The server's own refusal of the name shows under it.
 *
 * The phone's own sheet (iOS's page sheet, swiped down to put away; Android's full-screen dialog) holds the design's
 * content.
 */
export function GroupSheet({
  open,
  order,
  bots,
  onClose,
  onCreate,
  onEdit,
}: {
  open: GroupSheetFor | null;
  order: BotOrder;
  /** Every Bot the person can see, in their order. */
  bots: RowBot[];
  onClose: () => void;
  onCreate: (name: string, botIds: string[]) => Promise<GroupRefusal | null>;
  onEdit: (
    group: BotGroup,
    name: string,
    botIds: string[],
  ) => Promise<GroupRefusal | null>;
}) {
  const insets = useSafeAreaInsets();
  const editing = open?.kind === "edit" ? open.group : undefined;
  const [name, setName] = useState("");
  const [chosen, setChosen] = useState<string[]>([]);
  const [refused, setRefused] = useState<GroupRefusal | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    setRefused(null);
    setBusy(false);
    if (open.kind === "edit") {
      setName(open.group.name);
      setChosen(open.group.bots.map((b) => b.botId));
    } else {
      setName("");
      setChosen(open.botIds);
    }
  }, [open]);

  const problem = groupNameProblem(order, name, editing?.id);
  const nameError =
    refused?.field === "name" ? refused.message : problem || undefined;
  const ready = problem === null && chosen.length > 0 && !busy;
  const toggle = (botId: string) =>
    setChosen((now) =>
      now.includes(botId) ? now.filter((id) => id !== botId) : [...now, botId],
    );
  // Ticked Bots join in the order the list shows them.
  const inOrder = () =>
    bots.map((bot) => bot.id).filter((id) => chosen.includes(id));
  async function save() {
    if (!ready) return;
    setBusy(true);
    const refusal = editing
      ? await onEdit(editing, name, inOrder())
      : await onCreate(name, inOrder());
    setBusy(false);
    if (refusal) setRefused(refusal);
    else onClose();
  }

  return (
    <Modal
      visible={open !== null}
      animationType="slide"
      presentationStyle={Platform.OS === "ios" ? "pageSheet" : undefined}
      onRequestClose={onClose}
    >
      <View
        className="flex-1 bg-background"
        style={{ paddingBottom: Math.max(12, insets.bottom) }}
      >
        <View className="items-center px-[21px] pt-4 pb-2">
          <Text
            accessibilityRole="header"
            className="font-semibold text-[17px] leading-[22px]"
          >
            {editing ? "Edit group" : "New group"}
          </Text>
        </View>
        <ScrollView
          className="flex-1"
          contentContainerClassName="gap-1 px-[21px] pb-4"
          keyboardShouldPersistTaps="handled"
        >
          {refused && refused.field !== "name" ? (
            <Notice message={refused.message} />
          ) : null}
          <TextField isRequired isInvalid={Boolean(nameError)}>
            <Label>Group name</Label>
            <Input
              placeholder="e.g. Product team"
              value={name}
              maxLength={GROUP_NAME_MAX}
              autoFocus={!editing}
              autoComplete="off"
              onChangeText={(text) => {
                setName(text);
                if (refused?.field === "name") setRefused(null);
              }}
              onSubmitEditing={() => void save()}
            />
            <FieldError>{nameError}</FieldError>
          </TextField>
          <View className="mt-5 mb-1.5 flex-row items-center justify-between">
            <Text className="font-medium text-[12.5px]">Bots</Text>
            <Text tone="muted" className="text-[12.5px]">
              {`${chosen.length} selected`}
            </Text>
          </View>
          {bots.map((bot) => {
            const checked = chosen.includes(bot.id);
            const note = membershipNote(order, bot.id, editing?.id, checked);
            return (
              <Pressable
                key={bot.id}
                accessibilityRole="checkbox"
                accessibilityLabel={note ? `${bot.name}, ${note}` : bot.name}
                accessibilityState={{ checked }}
                onPress={() => toggle(bot.id)}
                className="min-h-11 flex-row items-center gap-2.5 rounded-[3px] px-1 active:bg-fill"
              >
                <BotOrb
                  seed={bot.avatarSeed || bot.id}
                  finish={bot.finish}
                  name=""
                  size={23}
                />
                <Text numberOfLines={1} className="shrink text-[15px]">
                  {bot.name}
                </Text>
                <View className="flex-1 items-end">
                  {note ? (
                    <Text
                      numberOfLines={1}
                      tone="muted"
                      className="text-[12px]"
                    >
                      {note}
                    </Text>
                  ) : null}
                </View>
                <View
                  className={cn(
                    "size-5 items-center justify-center rounded-[5px] border",
                    checked ? "border-accent bg-accent" : "border-border",
                  )}
                >
                  {checked ? (
                    <Icon
                      icon={IconCheck}
                      size={14}
                      color="accent-accent-foreground"
                    />
                  ) : null}
                </View>
              </Pressable>
            );
          })}
        </ScrollView>
        <View className="flex-row items-center gap-2 border-border border-t px-[21px] pt-3">
          <Text tone="muted" className="flex-1 text-[12px]">
            Only visible to you
          </Text>
          <Button variant="ghost" onPress={onClose}>
            Cancel
          </Button>
          <Button isDisabled={!ready} onPress={() => void save()}>
            {editing ? "Save changes" : "Create group"}
          </Button>
        </View>
      </View>
    </Modal>
  );
}
