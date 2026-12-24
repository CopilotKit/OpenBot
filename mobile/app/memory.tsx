import { Redirect, Stack } from "expo-router";
import { Button } from "heroui-native/button";
import { TextArea } from "heroui-native/text-area";
import { TextField } from "heroui-native/text-field";
import { useState } from "react";
import { Alert, Pressable, View } from "react-native";
import { ME, type Memory, ORGANIZATION_ID } from "../src/api";
import {
  createMemory,
  deleteMemory,
  listMemories,
  updateMemory,
} from "../src/api/generated/memory/memory";
import type { UpdateMemoryRequest } from "../src/api/generated/model";
import { authClient } from "../src/auth";
import {
  CardRow,
  EmptyState,
  LoadMore,
  Notice,
  Refresh,
  Screen,
  ScreenSectionList,
  Section,
  Text,
  Toggle,
} from "../src/components";
import { headerActions } from "../src/header";
import { IconBrain, IconPlus } from "../src/icons";
import { useAction } from "../src/use-action";
import { useFocusRefresh } from "../src/use-focus-refresh";
import { useNewestPages } from "../src/use-newest-pages";
import { usePull } from "../src/use-pull";

/**
 * Where a memory came from, said once: "You wrote this", "Learned by Inbox Zero, from Gmail",
 * "Imported from Notion: Company overview". `provenance` is the source in words ("You" for the
 * person's own), so the person's own line doesn't repeat it.
 */
function origin(memory: Memory) {
  const from = memory.provenance?.trim();
  switch (memory.formedBy) {
    case "person":
      return "You wrote this";
    case "bot":
      return from ? `Learned by ${from}` : "A Bot learned this";
    case "import":
      return from ? `Imported from ${from}` : "Imported";
    case "intelligence":
      return "Kept in the backend";
    default:
      return from || "Remembered";
  }
}

/**
 * What your Bots remember about you: read, add, edit, switch off and delete. The memories are one
 * card of rows, each its words, where it came from, and a switch for whether the Bots use it. A new
 * one is the + in the header; tapping one edits it, and deleting is there too. Every write carries
 * an Idempotency-Key, which the API client's mutator adds.
 */
export default function MemoryScreen() {
  const { data: session, isPending } = authClient.useSession();
  const action = useAction();
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState<{ id: string; content: string }>();
  // A page at a time, newest first: what the Bots remember only grows.
  const memories = useNewestPages(
    {
      queryKey: ["memories"],
      idOf: (memory: Memory) => memory.id,
      readPage: async (page) => {
        const answer = await listMemories(ORGANIZATION_ID, ME, page);
        return { items: answer.memories, nextCursor: answer.nextCursor };
      },
    },
    Boolean(session),
  );
  const pull = usePull(memories.refresh);
  // A Bot remembers things in the conversations, and no event says so: the newest page is read again when the screen
  // is back in view. The older pages the person scrolled through stay as they were.
  useFocusRefresh(memories.readNewest);
  if (!session && !isPending) return <Redirect href="/" />;

  // What the person changes is written into the list from the server's answer, not read again page by page.
  const change = (id: string, body: UpdateMemoryRequest) =>
    action.run(id, async () => {
      const changed = await updateMemory(ORGANIZATION_ID, ME, id, body);
      memories.patch((items) =>
        items.map((memory) => (memory.id === id ? changed : memory)),
      );
    });
  const add = () => {
    setEditing(undefined);
    setAdding(true);
  };
  const remove = (memory: Memory) =>
    Alert.alert("Delete this memory?", memory.content, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () => {
          void action
            .run(memory.id, async () => {
              await deleteMemory(ORGANIZATION_ID, ME, memory.id);
              memories.patch((items) =>
                items.filter((each) => each.id !== memory.id),
              );
            })
            .then((deleted) => {
              if (deleted) setEditing(undefined);
            });
        },
      },
    ]);

  const list = memories.data;
  // One card of rows, only those near the screen drawn: what a Bot remembers can run to thousands.
  const sections = list?.length ? [{ data: list }] : [];
  const problem = action.error || memories.error || undefined;
  // Above the memories, only while there is something to say or a memory being written.
  const header =
    !problem && !adding ? undefined : (
      <View className="gap-6 pb-6">
        <Notice message={problem} />
        {adding ? (
          <Section title="New memory">
            <Editor
              label="New memory"
              placeholder="Something your Bots should remember"
              value={draft}
              onChange={setDraft}
              busy={Boolean(action.busy)}
              saveLabel={action.busy === "add" ? "Remembering…" : "Remember"}
              onCancel={() => {
                setAdding(false);
                setDraft("");
              }}
              onSave={() => {
                void action
                  .run("add", async () => {
                    const added = await createMemory(ORGANIZATION_ID, ME, {
                      content: draft.trim(),
                    });
                    // The newest first, as the server lists them.
                    memories.patch((items) => [
                      added,
                      ...items.filter((each) => each.id !== added.id),
                    ]);
                  })
                  .then((added) => {
                    if (!added) return;
                    setDraft("");
                    setAdding(false);
                  });
              }}
            />
          </Section>
        ) : null}
      </View>
    );
  return (
    <Screen>
      <Stack.Screen
        options={headerActions([
          { label: "Add a memory", sf: "plus", icon: IconPlus, onPress: add },
        ])}
      />
      <ScreenSectionList
        keyboardAware
        className="flex-1"
        contentContainerClassName="px-4 pt-6 pb-12"
        refreshControl={
          <Refresh refreshing={pull.refreshing} onRefresh={pull.onRefresh} />
        }
        sections={sections}
        keyExtractor={(memory) => memory.id}
        // The row being edited redraws as its words change, and every row as a change starts and ends.
        extraData={`${editing?.id}:${editing?.content}:${action.busy}`}
        ListHeaderComponent={header}
        ListEmptyComponent={
          list?.length === 0 && !adding && !memories.more ? (
            <EmptyState
              icon={IconBrain}
              title="No memories yet"
              description="Your Bots remember what you add here and what they learn about you."
              action={
                <Button size="sm" variant="secondary" onPress={add}>
                  Add a memory
                </Button>
              }
            />
          ) : undefined
        }
        renderItem={({ item: memory, index, section }) => (
          <CardRow
            iconless
            first={index === 0}
            last={index === section.data.length - 1}
          >
            {editing?.id === memory.id ? (
              <View className="px-3 py-3">
                <Editor
                  label="Edit memory"
                  value={editing.content}
                  onChange={(content) => setEditing({ id: memory.id, content })}
                  busy={Boolean(action.busy)}
                  saveLabel="Save"
                  onCancel={() => setEditing(undefined)}
                  onSave={() => {
                    void change(memory.id, {
                      content: editing.content.trim(),
                    }).then((saved) => {
                      if (saved) setEditing(undefined);
                    });
                  }}
                  onDelete={() => remove(memory)}
                />
              </View>
            ) : (
              <MemoryRow
                memory={memory}
                busy={Boolean(action.busy)}
                onEdit={() => {
                  setAdding(false);
                  setEditing({ id: memory.id, content: memory.content });
                }}
                onUse={(enabled) => void change(memory.id, { enabled })}
                onConfirm={() =>
                  void change(memory.id, { reviewState: "confirmed" })
                }
              />
            )}
          </CardRow>
        )}
        ListFooterComponent={
          list?.length ? (
            <View className="gap-6 pt-2">
              <Text variant="caption" tone="muted" className="px-1 leading-4">
                Your Bots use these facts when they work for you. Switch one off
                to stop using it without deleting it.
              </Text>
              <LoadMore
                more={memories.more}
                loading={memories.loadingMore}
                onPress={() => void memories.loadMore()}
              />
            </View>
          ) : undefined
        }
      />
    </Screen>
  );
}

/**
 * One memory as a row: its words, where it came from, and the switch for whether the Bots use it.
 * One a Bot formed that the person hasn't looked at says so, in the color of what waits on them,
 * with Confirm beside it. Tapping the words edits it.
 */
function MemoryRow({
  memory,
  busy,
  onEdit,
  onUse,
  onConfirm,
}: {
  memory: Memory;
  busy: boolean;
  onEdit: () => void;
  onUse: (enabled: boolean) => void;
  onConfirm: () => void;
}) {
  const unreviewed = memory.reviewState === "unreviewed";
  return (
    <View className="flex-row items-start gap-3 px-3 py-3">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={memory.content}
        accessibilityHint="Edit or delete this memory"
        disabled={busy}
        onPress={onEdit}
        className="flex-1 gap-1 active:opacity-60"
      >
        <Text tone={memory.enabled ? "default" : "muted"}>
          {memory.content}
        </Text>
        <Text variant="caption" tone="muted">
          {origin(memory)}
        </Text>
        {unreviewed ? (
          <View className="mt-1.5 flex-row items-center gap-3">
            <Text variant="caption" tone="warning" className="flex-1">
              Not reviewed. Your Bots use it once you confirm it.
            </Text>
            <Button
              size="sm"
              variant="secondary"
              isDisabled={busy}
              onPress={onConfirm}
            >
              Confirm
            </Button>
          </View>
        ) : null}
      </Pressable>
      <Toggle
        label="Use this memory"
        value={memory.enabled}
        disabled={busy}
        onValueChange={onUse}
      />
    </View>
  );
}

/**
 * A memory being written: the field, then Cancel and the button that saves it, and Delete at the
 * start when it is one that exists. Delete is quiet text, and asks before it deletes.
 */
function Editor({
  label,
  placeholder,
  value,
  onChange,
  busy,
  saveLabel,
  onCancel,
  onSave,
  onDelete,
}: {
  label: string;
  placeholder?: string;
  value: string;
  onChange: (value: string) => void;
  busy: boolean;
  saveLabel: string;
  onCancel: () => void;
  onSave: () => void;
  onDelete?: () => void;
}) {
  return (
    <View className="gap-3">
      <TextField>
        <TextArea
          accessibilityLabel={label}
          placeholder={placeholder}
          value={value}
          onChangeText={onChange}
          maxLength={6000}
          autoFocus
        />
      </TextField>
      <View className="flex-row items-center gap-2">
        {onDelete ? (
          <Button
            size="sm"
            variant="ghost"
            isDisabled={busy}
            onPress={onDelete}
          >
            <Button.Label className="text-danger">Delete</Button.Label>
          </Button>
        ) : null}
        <View className="flex-1" />
        <Button size="sm" variant="ghost" onPress={onCancel}>
          Cancel
        </Button>
        <Button size="sm" isDisabled={busy || !value.trim()} onPress={onSave}>
          {saveLabel}
        </Button>
      </View>
    </View>
  );
}
