import { expect, test } from "bun:test";
import {
  type ArtifactActivity,
  deliverArtifactActivity,
  onArtifactActivity,
  onArtifactResync,
  parseArtifactActivity,
  resyncArtifacts,
} from "@/lib/artifacts/activity";
import { parseChannelSocketMessage } from "@/lib/channels/use-channel-events";

/*
 * The conversation events socket's artifactActivity (api/asyncapi.yaml): read apart from a
 * conversation's activity, kept to the organization on screen, and handed to whoever shows that
 * artifact. Frames are the AsyncAPI file's own shapes.
 */

const comments = JSON.stringify({
  artifactId: "art_1",
  organizationId: "default",
  artifactChanged: ["comments"],
  threadId: "thread_1",
});

test("an artifact's activity is read as such, and a conversation's activity is not", () => {
  expect(parseArtifactActivity(comments, "default")).toEqual({
    artifactId: "art_1",
    organizationId: "default",
    artifactChanged: ["comments"],
    threadId: "thread_1",
  });
  // The roster drops it: it names no conversation.
  expect(parseChannelSocketMessage(comments, "default")).toBeNull();

  const conversation = JSON.stringify({
    channelId: "c1",
    memberIds: ["u1"],
    lastMessage: "hi",
    lastMessageAt: null,
    lastMessageAgentId: null,
  });
  expect(parseArtifactActivity(conversation, "default")).toBeNull();
  expect(parseArtifactActivity(JSON.stringify({ resync: true }))).toBeNull();
  // A dataChanged hint is not one either.
  expect(
    parseArtifactActivity(
      JSON.stringify({ changed: ["bots"], organizationId: "default" }),
      "default",
    ),
  ).toBeNull();
});

test("frames for another organization, with nothing changed, or that are not JSON objects are dropped", () => {
  expect(parseArtifactActivity(comments, "org_other")).toBeNull();
  for (const bad of [
    "not json",
    "null",
    "5",
    "[]",
    JSON.stringify({
      artifactId: "art_1",
      organizationId: "default",
      artifactChanged: [],
    }),
    JSON.stringify({
      artifactId: "",
      organizationId: "default",
      artifactChanged: ["comments"],
    }),
  ])
    expect(parseArtifactActivity(bad, "default")).toBeNull();
  expect(parseArtifactActivity(new Blob([comments]), "default")).toBeNull();
});

test("presence carries who has it open, and a kind this app doesn't know is kept for listeners to ignore", () => {
  const parsed = parseArtifactActivity(
    JSON.stringify({
      artifactId: "art_1",
      organizationId: "default",
      artifactChanged: ["presence", "somethingNewer"],
      viewers: [
        {
          personId: "u_ana",
          name: "Ana Ruiz",
          image: null,
          since: "2026-11-30T10:00:00.000Z",
        },
        { name: "no id" },
      ],
    }),
    "default",
  );
  expect(parsed?.artifactChanged).toEqual(["presence", "somethingNewer"]);
  expect(parsed?.viewers).toEqual([
    {
      personId: "u_ana",
      name: "Ana Ruiz",
      image: null,
      since: "2026-11-30T10:00:00.000Z",
    },
  ]);
});

test("each artifact's listeners hear only their artifact, a failing one doesn't stop the rest, and a resync reaches all", () => {
  const heard: string[] = [];
  const stopOne = onArtifactActivity("art_1", () => {
    throw new Error("a listener that fails");
  });
  const stopTwo = onArtifactActivity("art_1", (activity) =>
    heard.push(`art_1:${activity.artifactChanged.join()}`),
  );
  const stopThree = onArtifactActivity("art_2", () => heard.push("art_2"));
  let resyncs = 0;
  const stopResync = onArtifactResync(() => {
    resyncs += 1;
  });
  const original = console.error;
  console.error = () => {};
  try {
    deliverArtifactActivity(
      parseArtifactActivity(comments, "default") as ArtifactActivity,
    );
  } finally {
    console.error = original;
  }
  expect(heard).toEqual(["art_1:comments"]);
  resyncArtifacts();
  expect(resyncs).toBe(1);

  stopOne();
  stopTwo();
  stopThree();
  stopResync();
  deliverArtifactActivity(
    parseArtifactActivity(comments, "default") as ArtifactActivity,
  );
  resyncArtifacts();
  expect(heard).toEqual(["art_1:comments"]);
  expect(resyncs).toBe(1);
});
