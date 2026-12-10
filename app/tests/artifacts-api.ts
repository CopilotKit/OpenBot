/**
 * The artifacts, artifact sharing and artifact exports areas of the API, as an in-memory server, for
 * the browser tests of the artifact screens.
 *
 * SPEC-EXACT, AND CHECKED TO BE. Every answer it gives is parsed with the response schema the client
 * is generated from (`@/lib/api/generated/*.zod.ts`), and every write it takes is checked against
 * the request's own schema, its Idempotency-Key and, for a restore, its If-Match. An answer or a
 * request the spec doesn't allow fails the test there, so this fake can't drift from the real server
 * without the test saying so. It keeps what the real one keeps: each artifact's versions (a save is
 * a new version, a restore copies an old one to the top), pins, who it is shared with, invitations
 * and exports.
 */

import {
  CreateArtifactExportBody,
  CreateArtifactExportResponse,
  GetArtifactExportResponse,
} from "@/lib/api/generated/artifact-exports/artifact-exports.zod";
import {
  CreateArtifactInviteBody,
  CreateArtifactInviteResponse,
  DismissArtifactAccessRequestResponse,
  GetArtifactSharingResponse,
  RedeemArtifactInviteBody,
  RedeemArtifactInviteResponse,
  RevokeArtifactInviteResponse,
  SetArtifactVisibilityBody,
  SetArtifactVisibilityResponse,
  ShareArtifactWithPersonBody,
  ShareArtifactWithPersonResponse,
  ShareArtifactWithTeamBody,
  ShareArtifactWithTeamResponse,
  UnshareArtifactWithPersonResponse,
  UnshareArtifactWithTeamResponse,
} from "@/lib/api/generated/artifact-sharing/artifact-sharing.zod";
import {
  DuplicateArtifactBody,
  DuplicateArtifactResponse,
  GetArtifactContentResponse,
  GetArtifactResponse,
  GetArtifactVersionResponse,
  ListArtifactsResponse,
  ListArtifactVersionsResponse,
  RestoreArtifactVersionResponse,
  UpdateArtifactBody,
  UpdateArtifactResponse,
} from "@/lib/api/generated/artifacts/artifacts.zod";
import type {
  Artifact,
  ArtifactAuthor,
  ArtifactInvite,
  ArtifactPersonGrant,
  ArtifactSharing,
  ArtifactTeamGrant,
  ArtifactVersion,
} from "@/lib/api/generated/model";

export const ORGANIZATION = "default";
export const ORGANIZATION_PATH = `/api/v2/organizations/${ORGANIZATION}`;
export const ARTIFACTS_PATH = `${ORGANIZATION_PATH}/artifacts`;

/** The artifacts host this fake's links point at, as Cloud's `artifacts.open.bot`. */
export const ARTIFACTS_HOST = "http://artifacts.openbot.test";

/**
 * How long a content ticket is good for: the server's `CONTENT_TICKET_SECONDS`
 * (artifacts/host/ticket.ts), five minutes.
 */
export const CONTENT_TICKET_MS = 5 * 60_000;

/** A content ticket made at `madeAt` (the page's clock), as the test's artifacts host reads it. */
export const testTicket = (madeAt: number) => `test-ticket-${madeAt}`;

/** When a test ticket was made, or null for anything that isn't one. */
export function ticketMadeAt(ticket: string | null): number | null {
  const found = /^test-ticket-(\d+)$/.exec(ticket ?? "");
  return found ? Number(found[1]) : null;
}

export type Person = {
  id: string;
  name: string | null;
  email: string;
  image: string | null;
};

export type SeedVersion = {
  author: ArtifactAuthor;
  note: string | null;
  createdAt: string;
  content: Record<string, unknown>;
  restoredFrom?: number | null;
  /**
   * A page version's still picture: `made` (named at once), `making` (null on every read, as while
   * the server is drawing it), or `{ after }` (null for that many reads, then made).
   */
  thumbnail?: "made" | "making" | { after: number };
};

/**
 * The two pictures every page version with one names, by SHA-256. The test serves them on the
 * asset route (`downloadArtifactAsset`) as real JPEGs it drew of the page in light and dark.
 */
export const THUMBNAIL_LIGHT_SHA = "1".repeat(64);
export const THUMBNAIL_DARK_SHA = "2".repeat(64);

export type SeedArtifact = {
  id: string;
  title: string;
  kind: string;
  owner: Person;
  visibility?: "private" | "organization" | "public";
  pinned?: boolean;
  conversationId?: string | null;
  canEdit?: boolean;
  canShare?: boolean;
  versions: SeedVersion[];
  people?: { person: Person; role: "viewer" | "editor" }[];
  teams?: {
    id: string;
    name: string;
    memberCount: number;
    role: "viewer" | "editor";
  }[];
  invites?: { id: string; email: string; status: string; expiresAt: string }[];
  requests?: {
    id: string;
    person: Person;
    role: "viewer" | "editor";
    message: string | null;
  }[];
};

export type Policy = { publicLinks: string; outsideInvites: string };

/** One request the fake was asked, for a test to read back. */
export type Asked = {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: unknown;
};

type Stored = SeedArtifact & {
  visibility: "private" | "organization" | "public";
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
  people: { person: Person; role: "viewer" | "editor" }[];
  teams: {
    id: string;
    name: string;
    memberCount: number;
    role: "viewer" | "editor";
  }[];
  invites: { id: string; email: string; status: string; expiresAt: string }[];
  requests: {
    id: string;
    person: Person;
    role: "viewer" | "editor";
    message: string | null;
  }[];
};

type Answer = {
  status: number;
  json?: unknown;
  text?: string;
  headers?: Record<string, string>;
};

const problem = (status: number, code: string, detail: string): Answer => ({
  status,
  headers: { "content-type": "application/problem+json" },
  json: {
    type: `https://open.bot/errors/${code.toLowerCase().replaceAll("_", "-")}`,
    title: detail,
    status,
    detail,
    code,
  },
});

/** An answer the spec allows: parsed by the operation's own response schema, or the test fails. */
function spec(
  schema: { parse: (value: unknown) => unknown },
  body: unknown,
  status = 200,
): Answer {
  schema.parse(body);
  return { status, json: body };
}

const NOW = "2026-11-30T15:00:00.000Z";

export function createArtifactsServer(options: {
  me: Person;
  artifacts: SeedArtifact[];
  policy?: Policy;
  /** Who the signed-in person is to the server: a member, or somebody outside with no session. */
  outside?: boolean;
  /** Invitation codes that open an artifact on the artifacts host, by code. */
  codes?: Record<string, string>;
  /** Whether this OpenBot's mail server takes invitation emails. */
  emailsSent?: boolean;
}) {
  const policy: Policy = options.policy ?? {
    publicLinks: "allowed",
    outsideInvites: "allowed",
  };
  const store = new Map<string, Stored>();
  for (const seed of options.artifacts)
    store.set(seed.id, {
      ...seed,
      visibility: seed.visibility ?? "private",
      pinned: seed.pinned ?? false,
      createdAt: seed.versions[0]?.createdAt ?? NOW,
      updatedAt: seed.versions.at(-1)?.createdAt ?? NOW,
      people: seed.people ?? [],
      teams: seed.teams ?? [],
      invites: seed.invites ?? [],
      requests: seed.requests ?? [],
    });
  const asked: Asked[] = [];
  const exports = new Map<string, { polls: number }>();
  /** Artifacts this browser opened with an invitation's code. */
  const redeemed = new Set<string>();
  /** What somebody outside asked that the real server refuses them (401), for a test to read. */
  const outsideRefusals: string[] = [];
  let nextId = 1;

  /** The reads somebody outside may make of an artifact's link, as the real server answers them. */
  const outsideRead = (method: string, path: string) => {
    const found =
      /^\/api\/v2\/organizations\/[^/]+\/artifacts\/[^/]+(\/.*)?$/.exec(path);
    if (!found) return false;
    const rest = found[1] ?? "";
    if (method === "POST") return rest === "/exports";
    if (method !== "GET") return false;
    return (
      rest === "" ||
      rest === "/content" ||
      /^\/versions\/[^/]+$/.test(rest) ||
      /^\/assets\/[^/]+$/.test(rest) ||
      /^\/exports\/[^/]+(\/file)?$/.test(rest)
    );
  };

  /**
   * Whether the caller may view an artifact, by sharing's one rule as the real server reads it: a
   * member sees what this fake holds; somebody outside sees a public artifact while the admin lets
   * public links be, and one their invitation's code opened while the admin lets outside people in.
   * The policy is read on every request, so switching it off ends access at once.
   */
  const visible = (artifact: Stored) =>
    !options.outside ||
    (artifact.visibility === "public" && policy.publicLinks === "allowed") ||
    (redeemed.has(artifact.id) && policy.outsideInvites === "allowed");

  const versionOf = (artifact: Stored, number: number): ArtifactVersion => {
    const version = artifact.versions[number - 1] as SeedVersion;
    return {
      number,
      // Somebody outside learns whether a person or a Bot made it, never who, nor its note.
      author: options.outside
        ? { kind: version.author.kind, id: null, name: null, onBehalfOf: null }
        : version.author,
      note: options.outside ? null : version.note,
      restoredFrom: version.restoredFrom ?? null,
      createdAt: version.createdAt,
      bytes: JSON.stringify(version.content).length,
      current: number === artifact.versions.length,
    };
  };

  const summary = (artifact: Stored) => ({
    id: artifact.id,
    title: artifact.title,
    kind: artifact.kind,
    visibility: artifact.visibility,
    // Somebody outside is never told who in the organization owns it, nor where it was made.
    owner: {
      id: artifact.owner.id,
      name: options.outside ? null : artifact.owner.name,
    },
    source:
      artifact.conversationId && !options.outside
        ? { conversationId: artifact.conversationId, turnId: null }
        : null,
    pinned: options.outside ? false : artifact.pinned,
    canEdit: options.outside ? false : (artifact.canEdit ?? true),
    canDelete: !options.outside && artifact.owner.id === options.me.id,
    canShare: options.outside ? false : (artifact.canShare ?? true),
    createdAt: artifact.createdAt,
    updatedAt: artifact.updatedAt,
  });
  /**
   * A page's address on the artifacts host, as the server gives it: with a ticket naming a member,
   * and with none for somebody outside, whose own cookie (or nobody) is what the host reads. The
   * ticket says when it was made (`ticketMadeAt`), so the test's artifacts host refuses it once it
   * has run out, as the real one does (server artifacts/host/ticket.ts).
   */
  const contentUrl = (artifact: Stored, number?: number) =>
    artifact.kind !== "page"
      ? null
      : options.outside
        ? `${ARTIFACTS_HOST}/${artifact.id}/v/${number ?? artifact.versions.length}/content`
        : `${ARTIFACTS_HOST}/${artifact.id}${number === undefined ? "" : `/v/${number}`}/content?ticket=${testTicket(Date.now())}`;
  const record = (artifact: Stored): Artifact => ({
    ...summary(artifact),
    currentVersion: artifact.versions.length,
    ...(options.outside ? {} : { contentUrl: contentUrl(artifact) }),
  });
  /** How many times each page version's picture was asked for, for `{ after }`. */
  const pictureReads = new Map<string, number>();
  const picture = (artifact: Stored, number: number) => {
    if (artifact.kind !== "page") return {};
    const wanted = (artifact.versions[number - 1] as SeedVersion).thumbnail;
    const key = `${artifact.id}/${number}`;
    const reads = (pictureReads.get(key) ?? 0) + 1;
    pictureReads.set(key, reads);
    const made =
      wanted === "made" || (typeof wanted === "object" && reads > wanted.after);
    if (!made) return { thumbnail: null };
    const asset = (sha256: string) => ({
      sha256,
      contentType: "image/jpeg",
      bytes: 24_000,
      url: `${ARTIFACTS_PATH}/${artifact.id}/assets/${sha256}`,
      ref: `asset:${sha256}`,
    });
    return {
      thumbnail: {
        width: 1280,
        height: 720,
        light: asset(THUMBNAIL_LIGHT_SHA),
        dark: asset(THUMBNAIL_DARK_SHA),
      },
    };
  };
  const content = (artifact: Stored, number: number) => ({
    artifactId: artifact.id,
    kind: artifact.kind,
    version: versionOf(artifact, number),
    content: (artifact.versions[number - 1] as SeedVersion).content,
    contentUrl: contentUrl(artifact, number),
    ...picture(artifact, number),
  });
  const sharing = (artifact: Stored): ArtifactSharing => {
    const owner = artifact.owner.id === options.me.id;
    const editor = artifact.people.some(
      (grant) => grant.person.id === options.me.id && grant.role === "editor",
    );
    const canShare = owner || editor || (artifact.canShare ?? false);
    const publicAllowed = policy.publicLinks === "allowed";
    return {
      artifactId: artifact.id,
      organizationId: ORGANIZATION,
      url: `${ARTIFACTS_HOST}/${artifact.id}`,
      visibility: artifact.visibility,
      effectiveVisibility:
        artifact.visibility === "public" && !publicAllowed
          ? "organization"
          : artifact.visibility,
      owner: artifact.owner,
      access: {
        role: owner ? "owner" : editor ? "editor" : "viewer",
        source: owner ? "owner" : "person",
        canEdit: owner || editor,
        canShare,
        canChangeVisibility: owner,
        canDelete: owner,
      },
      people: artifact.people.map(
        (grant): ArtifactPersonGrant => ({
          person: grant.person,
          role: grant.role,
          grantedBy: artifact.owner.id,
          grantedAt: NOW,
        }),
      ),
      teams: artifact.teams.map(
        (team): ArtifactTeamGrant => ({
          team: { id: team.id, name: team.name, memberCount: team.memberCount },
          role: team.role,
          grantedBy: artifact.owner.id,
          grantedAt: NOW,
        }),
      ),
      invites: canShare
        ? artifact.invites.map(
            (invite): ArtifactInvite => ({
              id: invite.id,
              email: invite.email,
              role: "viewer",
              status: invite.status,
              invitedBy: artifact.owner.id,
              createdAt: NOW,
              expiresAt: invite.expiresAt,
              acceptedAt: invite.status === "accepted" ? NOW : null,
            }),
          )
        : [],
      accessRequests: canShare
        ? artifact.requests.map((request) => ({
            id: request.id,
            person: request.person,
            role: request.role,
            message: request.message,
            createdAt: NOW,
          }))
        : [],
      policy,
    };
  };

  /** Every write names a key of its own, as the spec asks. */
  const keyed = (headers: Record<string, string>) => {
    const key = headers["idempotency-key"];
    if (!key || key.length > 128)
      throw new Error(
        "A write without an Idempotency-Key, which the spec requires.",
      );
  };

  function answer(
    method: string,
    url: URL,
    headers: Record<string, string>,
    body: unknown,
  ): Answer | undefined {
    const path = url.pathname;
    if (
      !path.startsWith(ORGANIZATION_PATH) &&
      path !== "/api/v2/artifact-invites/redeem"
    )
      return undefined;
    asked.push({ method, path, headers, body });

    if (path === "/api/v2/artifact-invites/redeem" && method === "POST") {
      keyed(headers);
      const { artifactId, code } = RedeemArtifactInviteBody.parse(body);
      const normal = code.replaceAll(/[\s-]/g, "").toUpperCase();
      const opens = Object.entries(options.codes ?? {}).find(
        ([given]) => given.replaceAll("-", "").toUpperCase() === normal,
      );
      if (!opens || opens[1] !== artifactId)
        return problem(
          404,
          "INVITE_CODE_INVALID",
          "That code didn't work. Ask for a new invitation.",
        );
      redeemed.add(artifactId);
      return spec(RedeemArtifactInviteResponse, {
        artifactId,
        organizationId: ORGANIZATION,
        role: "viewer",
        url: `${ARTIFACTS_HOST}/${artifactId}`,
      });
    }

    // Somebody outside is refused by the real server's sign-in everywhere in the artifacts area but
    // the few reads an artifact's link makes: 401, whatever the artifact. (The rest of the
    // organization's address is the app's frame's, answered in artifacts-browser.ts.)
    if (
      options.outside &&
      (path === ARTIFACTS_PATH || path.startsWith(`${ARTIFACTS_PATH}/`)) &&
      !outsideRead(method, path)
    ) {
      outsideRefusals.push(`${method} ${path}`);
      return problem(401, "AUTH_UNAUTHENTICATED", "Authentication required.");
    }

    if (path === ARTIFACTS_PATH && method === "GET") {
      const view = url.searchParams.get("view") ?? "all";
      const kinds = url.searchParams.getAll("kind");
      const search = (url.searchParams.get("search") ?? "")
        .trim()
        .toLowerCase();
      const found = [...store.values()]
        .filter(visible)
        .filter((artifact) =>
          view === "mine"
            ? artifact.owner.id === options.me.id
            : view === "shared"
              ? artifact.owner.id !== options.me.id
              : view === "pinned"
                ? artifact.pinned
                : true,
        )
        .filter(
          (artifact) => kinds.length === 0 || kinds.includes(artifact.kind),
        )
        .filter(
          (artifact) =>
            !search || artifact.title.toLowerCase().includes(search),
        )
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      return spec(ListArtifactsResponse, {
        artifacts: found.map(summary),
        nextCursor: null,
      });
    }

    const match =
      /^\/api\/v2\/organizations\/default\/artifacts\/([^/]+)(\/.*)?$/.exec(
        path,
      );
    if (!match) return undefined;
    const artifact = store.get(decodeURIComponent(match[1] as string));
    const rest = match[2] ?? "";
    if (!artifact || !visible(artifact))
      return problem(404, "ARTIFACT_NOT_FOUND", "Couldn't find that artifact.");

    if (rest === "" && method === "GET")
      return spec(GetArtifactResponse, { artifact: record(artifact) });
    if (rest === "" && method === "PATCH") {
      keyed(headers);
      const change = UpdateArtifactBody.parse(body);
      if (change.pinned !== undefined) artifact.pinned = change.pinned;
      if (change.title !== undefined) artifact.title = change.title;
      return spec(UpdateArtifactResponse, { artifact: record(artifact) });
    }
    if (rest === "" && method === "DELETE") {
      keyed(headers);
      // Only its owner may, as the real server rules (the record's canDelete).
      if (artifact.owner.id !== options.me.id)
        return problem(
          403,
          "ARTIFACT_FORBIDDEN",
          "Only its owner can delete this artifact.",
        );
      store.delete(artifact.id);
      return { status: 204 };
    }
    if (rest === "/content" && method === "GET")
      return spec(
        GetArtifactContentResponse,
        content(artifact, artifact.versions.length),
      );
    if (rest === "/versions" && method === "GET")
      return spec(ListArtifactVersionsResponse, {
        versions: artifact.versions
          .map((_, index) => versionOf(artifact, index + 1))
          .reverse(),
        nextCursor: null,
      });
    const version = /^\/versions\/(\d+)(\/restore)?$/.exec(rest);
    if (version) {
      const number = Number(version[1]);
      // Somebody outside reads the current version only; any other is not one they can read.
      if (
        number < 1 ||
        number > artifact.versions.length ||
        (options.outside && number !== artifact.versions.length)
      )
        return problem(
          404,
          "ARTIFACT_VERSION_NOT_FOUND",
          `This artifact has no version ${number}.`,
        );
      if (!version[2] && method === "GET")
        return spec(GetArtifactVersionResponse, content(artifact, number));
      if (version[2] && method === "POST") {
        keyed(headers);
        const current = artifact.versions.length;
        if (headers["if-match"] !== `"${current}"`)
          return problem(
            412,
            "ARTIFACT_VERSION_CONFLICT",
            `Version ${current} is the current one now.`,
          );
        const from = artifact.versions[number - 1] as SeedVersion;
        artifact.versions.push({
          author: { kind: "person", id: options.me.id, name: options.me.name },
          // As the server writes it (artifacts/service.ts restore): its own note when none is given.
          note: `Restored version ${number}`,
          createdAt: NOW,
          content: from.content,
          restoredFrom: number,
        });
        artifact.updatedAt = NOW;
        return spec(
          RestoreArtifactVersionResponse,
          {
            artifact: record(artifact),
            version: versionOf(artifact, artifact.versions.length),
          },
          201,
        );
      }
    }
    if (rest === "/duplicate" && method === "POST") {
      keyed(headers);
      const asked = DuplicateArtifactBody.parse(body ?? {});
      const from = artifact.versions[
        (asked.version ?? artifact.versions.length) - 1
      ] as SeedVersion;
      const id = `copy${String(nextId++).padStart(18, "0")}`;
      const copy: Stored = {
        ...artifact,
        id,
        title: asked.title ?? `${artifact.title} (copy)`,
        owner: options.me,
        visibility: "private",
        pinned: false,
        conversationId: null,
        versions: [
          {
            author: {
              kind: "person",
              id: options.me.id,
              name: options.me.name,
            },
            note: null,
            createdAt: NOW,
            content: from.content,
          },
        ],
        createdAt: NOW,
        updatedAt: NOW,
        people: [],
        teams: [],
        invites: [],
        requests: [],
      };
      store.set(id, copy);
      return spec(
        DuplicateArtifactResponse,
        { artifact: record(copy), version: versionOf(copy, 1) },
        201,
      );
    }

    if (rest === "/sharing" && method === "GET")
      return spec(GetArtifactSharingResponse, sharing(artifact));
    if (rest === "/sharing/visibility" && method === "PUT") {
      keyed(headers);
      const { visibility } = SetArtifactVisibilityBody.parse(body);
      if (visibility === "public" && policy.publicLinks !== "allowed")
        return problem(
          409,
          "PUBLIC_LINKS_OFF",
          "An admin turned off links anyone can open.",
        );
      artifact.visibility = visibility;
      return spec(SetArtifactVisibilityResponse, sharing(artifact));
    }
    const person = /^\/sharing\/people\/([^/]+)$/.exec(rest);
    if (person) {
      keyed(headers);
      const id = decodeURIComponent(person[1] as string);
      if (method === "PUT") {
        const { role } = ShareArtifactWithPersonBody.parse(body);
        const known =
          PEOPLE.find((one) => one.id === id) ??
          artifact.requests.find((request) => request.person.id === id)?.person;
        if (!known)
          return problem(
            404,
            "GRANTEE_NOT_FOUND",
            "Couldn't find that person.",
          );
        const grant = artifact.people.find((one) => one.person.id === id);
        if (grant) grant.role = role;
        else artifact.people.push({ person: known, role });
        artifact.requests = artifact.requests.filter(
          (request) => request.person.id !== id,
        );
        return spec(ShareArtifactWithPersonResponse, sharing(artifact));
      }
      if (method === "DELETE") {
        artifact.people = artifact.people.filter((one) => one.person.id !== id);
        return spec(UnshareArtifactWithPersonResponse, sharing(artifact));
      }
    }
    const team = /^\/sharing\/teams\/([^/]+)$/.exec(rest);
    if (team) {
      keyed(headers);
      const id = decodeURIComponent(team[1] as string);
      if (method === "PUT") {
        const { role } = ShareArtifactWithTeamBody.parse(body);
        const known = TEAMS.find((one) => one.id === id);
        if (!known)
          return problem(404, "GRANTEE_NOT_FOUND", "Couldn't find that team.");
        const grant = artifact.teams.find((one) => one.id === id);
        if (grant) grant.role = role;
        else artifact.teams.push({ ...known, role });
        return spec(ShareArtifactWithTeamResponse, sharing(artifact));
      }
      if (method === "DELETE") {
        artifact.teams = artifact.teams.filter((one) => one.id !== id);
        return spec(UnshareArtifactWithTeamResponse, sharing(artifact));
      }
    }
    if (rest === "/sharing/invites" && method === "POST") {
      keyed(headers);
      const { email } = CreateArtifactInviteBody.parse(body);
      const invite = {
        id: `invite${nextId++}`,
        email: email.toLowerCase(),
        status: "pending",
        expiresAt: "2026-12-07T15:00:00.000Z",
      };
      artifact.invites.unshift(invite);
      return spec(
        CreateArtifactInviteResponse,
        {
          invite: {
            id: invite.id,
            email: invite.email,
            role: "viewer",
            status: "pending",
            invitedBy: options.me.id,
            createdAt: NOW,
            expiresAt: invite.expiresAt,
            acceptedAt: null,
          },
          link: `${ARTIFACTS_HOST}/${artifact.id}?code=K7QXM-2RTPB`,
          code: "K7QXM-2RTPB",
          // This OpenBot sends no mail, so the person passes the link on themselves.
          emailed: options.emailsSent ?? true,
          sharing: sharing(artifact),
        },
        201,
      );
    }
    const invite = /^\/sharing\/invites\/([^/]+)$/.exec(rest);
    if (invite && method === "DELETE") {
      keyed(headers);
      artifact.invites = artifact.invites.filter((one) => one.id !== invite[1]);
      return spec(RevokeArtifactInviteResponse, sharing(artifact));
    }
    const request = /^\/sharing\/access-requests\/([^/]+)$/.exec(rest);
    if (request && method === "DELETE") {
      keyed(headers);
      artifact.requests = artifact.requests.filter(
        (one) => one.id !== request[1],
      );
      return spec(DismissArtifactAccessRequestResponse, sharing(artifact));
    }

    if (rest === "/exports" && method === "POST") {
      keyed(headers);
      const made = CreateArtifactExportBody.parse(body);
      const number = made.version ?? artifact.versions.length;
      if (options.outside && number !== artifact.versions.length)
        return problem(
          404,
          "ARTIFACT_VERSION_NOT_FOUND",
          `This artifact has no version ${number}.`,
        );
      const id = `v${number}-${made.format}`;
      exports.set(`${artifact.id}/${id}`, { polls: 0 });
      return spec(
        CreateArtifactExportResponse,
        {
          id,
          artifactId: artifact.id,
          version: number,
          format: made.format,
          status: "preparing",
          createdAt: NOW,
        },
        202,
      );
    }
    const exported = /^\/exports\/(v(\d+)-([a-z]+))(\/file)?$/.exec(rest);
    if (exported && method === "GET") {
      const id = exported[1] as string;
      const state = exports.get(`${artifact.id}/${id}`);
      if (
        !state ||
        (options.outside && Number(exported[2]) !== artifact.versions.length)
      )
        return problem(404, "ARTIFACT_EXPORT_NOT_FOUND", "Export it first.");
      const extension =
        exported[3] === "markdown" ? "md" : (exported[3] as string);
      const fileName = `${artifact.title}.${extension}`;
      if (exported[4])
        return {
          status: 200,
          text: "%PDF-1.7 fake",
          headers: {
            "content-type": "application/octet-stream",
            "content-disposition": `attachment; filename="${fileName}"`,
          },
        };
      // Ready on the second look, as a file the server took a moment to make.
      state.polls += 1;
      const ready = state.polls >= 2;
      return spec(GetArtifactExportResponse, {
        id,
        artifactId: artifact.id,
        version: Number(exported[2]),
        format: exported[3],
        status: ready ? "ready" : "preparing",
        createdAt: NOW,
        ...(ready
          ? {
              finishedAt: NOW,
              fileName,
              mediaType: "application/pdf",
              bytes: 13,
            }
          : {}),
      });
    }
    return undefined;
  }

  return { answer, asked, store, policy, redeemed, outsideRefusals };
}

export type ArtifactsServer = ReturnType<typeof createArtifactsServer>;

/* ------------------------------------------------------------------------------------- Seed data */

const person = (id: string, name: string, email: string): Person => ({
  id,
  name,
  email,
  image: null,
});

export const DANA = person(
  "dana",
  "Dana Whitfield",
  "dana.whitfield@northwind.example",
);
export const SAM = person("sam", "Sam Ortiz", "sam.ortiz@northwind.example");
export const PRIYA = person(
  "priya",
  "Priya Nair",
  "priya.nair@northwind.example",
);
export const TOM = person("tom", "Tom Becker", "tom.becker@northwind.example");
export const PEOPLE = [DANA, SAM, PRIYA, TOM];
export const TEAMS = [
  { id: "team_sales", name: "Sales", memberCount: 4 },
  { id: "team_finance", name: "Finance", memberCount: 12 },
];

const botFor = (who: Person): ArtifactAuthor => ({
  kind: "bot",
  id: "researcher",
  name: "Researcher",
  onBehalfOf: { id: who.id, name: who.name },
});

const PLAN_V1 = `# Q3 launch plan

## Goals
- Ship the new onboarding to every workspace
- Grow weekly active teams by 15%

## Timeline
| Week | Milestone |
| --- | --- |
| 1 | Beta to design partners |
| 4 | General availability |
`;

const PLAN_V2 = `${PLAN_V1}
## Risks
- The billing migration lands the same week as GA.
`;

const PLAN_V3 = PLAN_V2.replace(
  "Grow weekly active teams by 15%",
  "Grow weekly active teams by 20%",
).concat("\n## Owners\n- Launch: Dana Whitfield\n- Billing: Sam Ortiz\n");

/** The artifact the conversation's cards are about: three versions, two of them a Bot's for Dana. */
export const PLAN_ID = "q7JvXh2cR0aW9mBkTn4sLe";
export const DASHBOARD_ID = "Bm4kT9vXq2Lw7Rz1Hc8NpA";
export const DECK_ID = "Zx3Ty8Wq1Pk6Lm2Nb7Vc4D";
export const SHEET_ID = "Hn5Rf2Kd8Js1Qa9Ue3Wp6Y";
export const PAGE_ID = "Pc7Gm4Xs1Vb9Nk2Tz5Lq8R";
export const SHARED_ID = "Sd2Wf8Lk3Mn6Pq1Rt9Xv4B";
export const DIAGRAM_ID = "Dg4Hk8Pw2Qs6Xm1Zr9Tn3V";
/** A page whose picture the server is still drawing: null on every read. */
export const PAGE_MAKING_ID = "Pm2Kx7Wd4Rt9Ls1Vq6Nb3J";
/** A page whose picture comes after two reads, as one does a moment after a save. */
export const PAGE_LATER_ID = "Pl8Zc3Mv6Hy1Qw4Tf9Rk2G";

const PAGE_SOURCE = {
  files: {
    "App.tsx":
      "export default function App() {\n  return <h1>Pricing</h1>;\n}\n",
  },
  entry: "App.tsx",
};

export function seedArtifacts(): SeedArtifact[] {
  return [
    {
      id: PLAN_ID,
      title: "Q3 launch plan",
      kind: "document",
      owner: DANA,
      pinned: true,
      conversationId: "launch",
      versions: [
        {
          author: botFor(DANA),
          note: "First draft",
          createdAt: "2026-11-30T09:00:00.000Z",
          content: { markdown: PLAN_V1 },
        },
        {
          author: botFor(DANA),
          note: "Added the risks",
          createdAt: "2026-11-30T11:30:00.000Z",
          content: { markdown: PLAN_V2 },
        },
        {
          author: { kind: "person", id: DANA.id, name: DANA.name },
          note: "Raised the growth goal",
          createdAt: "2026-11-30T14:10:00.000Z",
          content: { markdown: PLAN_V3 },
        },
      ],
      people: [{ person: SAM, role: "editor" }],
      teams: [{ ...TEAMS[0], role: "viewer" } as Stored["teams"][number]],
      invites: [
        {
          id: "invite_ext",
          email: "alex@partner.example",
          status: "pending",
          expiresAt: "2026-12-05T15:00:00.000Z",
        },
      ],
      requests: [
        {
          id: "req_1",
          person: PRIYA,
          role: "viewer",
          message: "Can I see the timeline?",
        },
      ],
    },
    {
      id: DASHBOARD_ID,
      title: "Pipeline dashboard",
      kind: "dashboard",
      owner: DANA,
      visibility: "organization",
      conversationId: "launch",
      versions: [
        {
          author: {
            kind: "connected-bot",
            id: "forecaster",
            name: "Forecaster",
            onBehalfOf: { id: DANA.id, name: DANA.name },
          },
          note: null,
          createdAt: "2026-11-30T12:00:00.000Z",
          content: {
            datasets: {
              pipeline: {
                columns: [
                  { key: "stage", label: "Stage" },
                  { key: "deals", label: "Deals", type: "number" },
                  { key: "value", label: "Value", type: "currency" },
                ],
                rows: [
                  ["Lead", 42, 210000],
                  ["Qualified", 18, 160000],
                  ["Proposal", 9, 120000],
                  ["Won", 4, 64000],
                ],
              },
            },
            widgets: [
              {
                id: "deals",
                type: "metric",
                dataset: "pipeline",
                value: "deals",
                title: "Open deals",
              },
              {
                id: "value",
                type: "metric",
                dataset: "pipeline",
                value: "value",
                title: "Pipeline value",
              },
              {
                id: "byStage",
                type: "bar",
                dataset: "pipeline",
                x: "stage",
                y: ["deals"],
                title: "Deals by stage",
              },
              {
                id: "table",
                type: "table",
                dataset: "pipeline",
                title: "Every stage",
              },
            ],
          },
        },
      ],
    },
    {
      id: DECK_ID,
      title: "Board update, November",
      kind: "slides",
      owner: DANA,
      versions: [
        {
          author: botFor(DANA),
          note: null,
          createdAt: "2026-11-29T10:00:00.000Z",
          content: {
            slides: [
              {
                layout: "title",
                blocks: [
                  { type: "title", text: "Board update" },
                  { type: "text", text: "November 2026" },
                ],
              },
              {
                layout: "title-body",
                blocks: [
                  { type: "title", text: "Highlights" },
                  {
                    type: "bullets",
                    items: [
                      "Revenue up 18%",
                      "Two enterprise wins",
                      "Hiring on plan",
                    ],
                  },
                ],
              },
            ],
          },
        },
      ],
    },
    {
      id: SHEET_ID,
      title: "Hiring tracker",
      kind: "sheet",
      owner: DANA,
      versions: [
        {
          author: { kind: "person", id: DANA.id, name: DANA.name },
          note: null,
          createdAt: "2026-11-28T10:00:00.000Z",
          content: {
            sheets: [
              {
                name: "Open roles",
                columns: [
                  { key: "role", label: "Role" },
                  { key: "team", label: "Team" },
                  { key: "stage", label: "Stage" },
                ],
                rows: [
                  ["Account executive", "Sales", "Onsite"],
                  ["Data engineer", "Platform", "Offer"],
                ],
              },
            ],
          },
        },
      ],
    },
    {
      id: PAGE_ID,
      title: "Pricing calculator",
      kind: "page",
      owner: DANA,
      versions: [
        {
          author: botFor(DANA),
          note: null,
          createdAt: "2026-11-27T10:00:00.000Z",
          content: PAGE_SOURCE,
          thumbnail: "made",
        },
      ],
    },
    {
      id: DIAGRAM_ID,
      title: "Signup flow",
      kind: "diagram",
      owner: DANA,
      conversationId: "launch",
      versions: [
        {
          author: botFor(DANA),
          note: null,
          createdAt: "2026-11-27T09:00:00.000Z",
          content: {
            format: "mermaid",
            source:
              "flowchart LR\n  A[Visit pricing] --> B{Pick a plan}\n  B -->|Team| C[Start trial]\n  B -->|Enterprise| D[Talk to sales]\n  C --> E[Invite the team]",
          },
        },
      ],
    },
    {
      id: PAGE_MAKING_ID,
      title: "Mortgage calculator",
      kind: "page",
      owner: DANA,
      conversationId: "launch",
      versions: [
        {
          author: botFor(DANA),
          note: null,
          createdAt: "2026-11-26T12:00:00.000Z",
          content: PAGE_SOURCE,
          thumbnail: "making",
        },
      ],
    },
    {
      id: PAGE_LATER_ID,
      title: "Launch countdown",
      kind: "page",
      owner: DANA,
      conversationId: "launch",
      versions: [
        {
          author: botFor(DANA),
          note: null,
          createdAt: "2026-11-26T11:00:00.000Z",
          content: PAGE_SOURCE,
          thumbnail: { after: 2 },
        },
      ],
    },
    {
      id: SHARED_ID,
      title: "EMEA renewals review",
      kind: "document",
      owner: SAM,
      visibility: "public",
      canEdit: false,
      canShare: false,
      versions: [
        {
          author: {
            kind: "bot",
            id: "analyst",
            name: "Analyst",
            onBehalfOf: { id: SAM.id, name: SAM.name },
          },
          note: null,
          createdAt: "2026-11-26T10:00:00.000Z",
          content: {
            markdown:
              "# EMEA renewals\n\nNine renewals are due this quarter. Two are at risk.\n",
          },
        },
      ],
    },
  ];
}
