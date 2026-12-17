/**
 * Bot admin's folders as the server answers them (api/openapi/bot-admin-folders.yaml), for a test
 * that serves the app with MSW at the API's own addresses.
 *
 * One organization's state, kept as the server keeps it: folders in the Org library and in the
 * caller's My bots, where each Bot sits, and the Bots the caller can use. It keeps the spec's rules,
 * so a screen that breaks one is refused here as the real server refuses it:
 *
 * - outside Bot admin every operation answers 403 BOT_ADMIN_OFF;
 * - only an admin adds to the Org library (403 PERMISSION_DENIED otherwise);
 * - a folder's parent is in the same place, at most 8 deep; a name is 1 to 100 characters, trimmed;
 * - a Bot in My bots is the caller's own; one put at the top of My bots is listed nowhere;
 * - every list pages with `limit` and `cursor`, `nextCursor` null ending it;
 * - every write carries an `Idempotency-Key`.
 */
import { HttpResponse, http } from "msw";
import { getCreateBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import type { Bot, BotFolder, BotPlace } from "@/lib/api/generated/model";
import { getGetDeploymentResponseMock } from "@/lib/api/generated/organization-settings/organization-settings.msw";

const ORGANIZATION = "*/api/v2/organizations/:organizationId";

type Space = "library" | "mine";

export type FolderSeed = {
  id: string;
  space: Space;
  parentId?: string | null;
  name: string;
};

export type BotSeed = {
  id: string;
  name: string;
  mine: boolean;
  /** Where it sits: absent for nowhere (the top of its owner's My bots, or shared). */
  place?: { space: Space; folderId: string | null };
};

export type SentRequest = {
  method: string;
  path: string;
  key: string | null;
  body: unknown;
};

/** A Bot as listBots answers it, from the spec's own example with this one's fields. */
export function botOf(id: string, name: string, mine: boolean): Bot {
  return {
    ...getCreateBotResponseMock().bot,
    id,
    name,
    avatarSeed: id,
    mine,
    canManage: mine,
    visibility: mine ? "private" : "public",
  };
}

function problem(status: number, code: string, detail: string) {
  return HttpResponse.json(
    { type: "about:blank", title: "Refused", status, code, detail },
    { status, headers: { "content-type": "application/problem+json" } },
  );
}

/** One page of `list`, as the server pages it: `limit` (capped at `pageSize`) from `cursor`. */
function pageOf<T>(list: readonly T[], url: URL, pageSize: number) {
  const limit = Math.min(
    Number(url.searchParams.get("limit") ?? 50) || 50,
    pageSize,
  );
  const start = Number(url.searchParams.get("cursor") ?? 0) || 0;
  const end = start + limit;
  return {
    items: list.slice(start, end),
    nextCursor: end < list.length ? String(end) : null,
  };
}

export function botFoldersServer(options: {
  botAdmin: boolean;
  admin: boolean;
  folders: FolderSeed[];
  bots: BotSeed[];
  /** At most this many to a page, so a screen that stops at the first page is caught. */
  pageSize?: number;
}) {
  const pageSize = options.pageSize ?? 2;
  let clock = Date.parse("2026-12-01T00:00:00Z");
  const now = () => {
    clock += 1000;
    return new Date(clock).toISOString();
  };
  const folders = options.folders.map((seed) => ({
    id: seed.id,
    space: seed.space,
    parentId: seed.parentId ?? null,
    name: seed.name,
    createdAt: now(),
  }));
  const bots = options.bots.map((seed) => botOf(seed.id, seed.name, seed.mine));
  const places = new Map<string, { space: Space; folderId: string | null }>();
  for (const seed of options.bots)
    if (seed.place) places.set(seed.id, seed.place);
  const requests: SentRequest[] = [];
  let made = 0;

  const canEdit = (space: Space) => space === "mine" || options.admin;
  const below = (id: string): Set<string> => {
    const ids = new Set([id]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const folder of folders)
        if (
          folder.parentId &&
          ids.has(folder.parentId) &&
          !ids.has(folder.id)
        ) {
          ids.add(folder.id);
          grew = true;
        }
    }
    return ids;
  };
  const depthOf = (id: string | null): number => {
    let depth = 0;
    let at = id;
    while (at) {
      depth += 1;
      at = folders.find((folder) => folder.id === at)?.parentId ?? null;
    }
    return depth;
  };
  const answerFolder = (folder: (typeof folders)[number]): BotFolder => {
    const inside = below(folder.id);
    let botCount = 0;
    for (const place of places.values())
      if (place.folderId && inside.has(place.folderId)) botCount += 1;
    return {
      id: folder.id,
      space: folder.space,
      parentId: folder.parentId,
      name: folder.name,
      botCount,
      canEdit: canEdit(folder.space),
      createdAt: folder.createdAt,
      updatedAt: folder.createdAt,
    };
  };
  const answerPlace = (botId: string): BotPlace | undefined => {
    const place = places.get(botId);
    const bot = bots.find((each) => each.id === botId);
    if (!place || !bot) return undefined;
    return {
      botId,
      name: bot.name,
      avatarSeed: bot.avatarSeed,
      space: place.space,
      folderId: place.folderId,
    };
  };
  const gate = () =>
    options.botAdmin
      ? undefined
      : problem(403, "BOT_ADMIN_OFF", "Bot admin isn't on for you.");

  const record = async (request: Request) => {
    const url = new URL(request.url);
    const text = request.method === "GET" ? "" : await request.clone().text();
    requests.push({
      method: request.method,
      path: `${url.pathname}${url.search}`,
      key: request.headers.get("idempotency-key"),
      body: text ? JSON.parse(text) : undefined,
    });
  };

  const handlers = [
    http.get(`${ORGANIZATION}/deployment`, async ({ request }) => {
      await record(request);
      return HttpResponse.json({
        ...getGetDeploymentResponseMock(),
        botAdmin: options.botAdmin,
      });
    }),
    http.get(`${ORGANIZATION}/bots`, async ({ request }) => {
      await record(request);
      return HttpResponse.json({ bots, nextCursor: null });
    }),
    http.post(`${ORGANIZATION}/bots`, async ({ request }) => {
      await record(request);
      const body = (await request.json()) as { name: string };
      made += 1;
      const bot = botOf(`bot_new_${made}`, body.name, true);
      bots.push(bot);
      return HttpResponse.json({ bot }, { status: 201 });
    }),
    http.get(`${ORGANIZATION}/bot-folders`, async ({ request }) => {
      await record(request);
      const refused = gate();
      if (refused) return refused;
      const ordered = [
        ...folders.filter((folder) => folder.space === "library"),
        ...folders.filter((folder) => folder.space === "mine"),
      ].map(answerFolder);
      const page = pageOf(ordered, new URL(request.url), pageSize);
      return HttpResponse.json({
        folders: page.items,
        canAddToLibrary: options.admin,
        nextCursor: page.nextCursor,
      });
    }),
    http.post(`${ORGANIZATION}/bot-folders`, async ({ request }) => {
      await record(request);
      const refused = gate();
      if (refused) return refused;
      if (!request.headers.get("idempotency-key"))
        return problem(
          400,
          "INVALID_REQUEST",
          "An Idempotency-Key is required.",
        );
      const body = (await request.json()) as {
        name?: string;
        space?: string;
        parentId?: string | null;
      };
      const name = (body.name ?? "").trim();
      if (body.space !== "library" && body.space !== "mine")
        return problem(400, "INVALID_BOT_FOLDER", "Say where the folder goes.");
      if (name === "" || name.length > 100)
        return problem(400, "INVALID_BOT_FOLDER", "Give the folder a name.");
      if (body.space === "library" && !options.admin)
        return problem(
          403,
          "PERMISSION_DENIED",
          "Only an admin can add to the Org library.",
        );
      const parentId = body.parentId ?? null;
      const parent = folders.find((folder) => folder.id === parentId);
      if (parentId && (!parent || parent.space !== body.space))
        return problem(400, "INVALID_BOT_FOLDER", "That folder isn't there.");
      if (depthOf(parentId) >= 8)
        return problem(
          400,
          "INVALID_BOT_FOLDER",
          "Folders sit at most 8 deep.",
        );
      made += 1;
      const space: Space = body.space;
      const folder = {
        id: `bfd_new_${made}`,
        space,
        parentId,
        name,
        createdAt: now(),
      };
      folders.push(folder);
      return HttpResponse.json(
        { folder: answerFolder(folder) },
        { status: 201 },
      );
    }),
    http.patch(
      `${ORGANIZATION}/bot-folders/:folderId`,
      async ({ request, params }) => {
        await record(request);
        const refused = gate();
        if (refused) return refused;
        const folder = folders.find((each) => each.id === params.folderId);
        if (!folder)
          return problem(
            404,
            "BOT_FOLDER_NOT_FOUND",
            "That folder isn't there.",
          );
        if (!canEdit(folder.space))
          return problem(
            403,
            "PERMISSION_DENIED",
            "Only an admin can change the Org library.",
          );
        const body = (await request.json()) as {
          name?: string;
          parentId?: string | null;
        };
        if (body.name !== undefined) {
          const name = body.name.trim();
          if (name === "" || name.length > 100)
            return problem(
              400,
              "INVALID_BOT_FOLDER",
              "Give the folder a name.",
            );
          folder.name = name;
        }
        if (body.parentId !== undefined) {
          if (body.parentId && below(folder.id).has(body.parentId))
            return problem(
              400,
              "INVALID_BOT_FOLDER",
              "A folder can't go inside itself.",
            );
          folder.parentId = body.parentId;
        }
        return HttpResponse.json({ folder: answerFolder(folder) });
      },
    ),
    http.delete(
      `${ORGANIZATION}/bot-folders/:folderId`,
      async ({ request, params }) => {
        await record(request);
        const refused = gate();
        if (refused) return refused;
        const folder = folders.find((each) => each.id === params.folderId);
        if (!folder) return new HttpResponse(null, { status: 204 });
        if (!canEdit(folder.space))
          return problem(
            403,
            "PERMISSION_DENIED",
            "Only an admin can change the Org library.",
          );
        // What it held moves up into its parent.
        for (const child of folders)
          if (child.parentId === folder.id) child.parentId = folder.parentId;
        for (const [botId, place] of places)
          if (place.folderId === folder.id) {
            if (place.space === "mine" && folder.parentId === null)
              places.delete(botId);
            else places.set(botId, { ...place, folderId: folder.parentId });
          }
        folders.splice(folders.indexOf(folder), 1);
        return new HttpResponse(null, { status: 204 });
      },
    ),
    http.get(`${ORGANIZATION}/bot-places`, async ({ request }) => {
      await record(request);
      const refused = gate();
      if (refused) return refused;
      const listed = [...places.keys()]
        .sort()
        .map(answerPlace)
        .filter((place): place is BotPlace => place !== undefined);
      const page = pageOf(listed, new URL(request.url), pageSize);
      return HttpResponse.json({
        places: page.items,
        nextCursor: page.nextCursor,
      });
    }),
    http.put(
      `${ORGANIZATION}/bot-places/:botId`,
      async ({ request, params }) => {
        await record(request);
        const refused = gate();
        if (refused) return refused;
        const botId = String(params.botId);
        const bot = bots.find((each) => each.id === botId);
        if (!bot) return problem(404, "BOT_NOT_FOUND", "That Bot isn't there.");
        const body = (await request.json()) as {
          space?: string;
          folderId?: string | null;
        };
        if (body.space !== "library" && body.space !== "mine")
          return problem(400, "INVALID_BOT_FOLDER", "Say where the Bot goes.");
        if (body.folderId === undefined)
          return problem(
            400,
            "INVALID_BOT_FOLDER",
            "Say which folder, or null for the top.",
          );
        const into =
          body.folderId === null
            ? undefined
            : folders.find((f) => f.id === body.folderId);
        if (body.folderId !== null && (!into || into.space !== body.space))
          return problem(400, "INVALID_BOT_FOLDER", "That folder isn't there.");
        const from = places.get(botId);
        if (
          (body.space === "library" || from?.space === "library") &&
          !options.admin
        )
          return problem(
            403,
            "PERMISSION_DENIED",
            "Only an admin can put a Bot in the Org library.",
          );
        if (body.space === "mine" && !bot.mine)
          return problem(
            403,
            "PERMISSION_DENIED",
            "Only its owner keeps a Bot in My bots.",
          );
        if (body.space === "mine" && body.folderId === null)
          places.delete(botId);
        else places.set(botId, { space: body.space, folderId: body.folderId });
        return HttpResponse.json({
          place: {
            botId,
            name: bot.name,
            avatarSeed: bot.avatarSeed,
            space: body.space,
            folderId: body.folderId,
          } satisfies BotPlace,
        });
      },
    ),
  ];

  return { handlers, requests, places, folders, bots };
}
