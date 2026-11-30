/**
 * What the browser knows about an artifact, as the API answers it.
 *
 * WRITTEN AHEAD OF THE SPEC. The artifacts area of api/openapi.yaml (`api/openapi/artifacts.yaml`)
 * is being written beside these screens. Until it lands these are its shapes as agreed in the design
 * (an artifact is a record with no content; the object store's versions are its history), and the
 * test servers answer in exactly these shapes. When the area lands, each type below becomes the
 * generated one (`export type Artifact = ArtifactModel`), and nothing that imports from here changes.
 */

/** What kind of thing an artifact is. Typed kinds draw with OpenBot's own components; a page runs sandboxed. */
export type ArtifactKind =
  | "document"
  | "slides"
  | "dashboard"
  | "sheet"
  | "diagram"
  | "page";

/** Who can open it: only its owner (and the people and teams named), everyone in the organization, or anyone with the link. */
export type ArtifactVisibility = "private" | "organization" | "public";

/**
 * Who made a version: a person, a Bot acting for a person, or a Bot connected to OpenBot that acted
 * on its own. The server names them; the browser only says it.
 */
export type ArtifactAuthor =
  | { kind: "person"; personId: string; name: string }
  | {
      kind: "bot";
      botId: string;
      botName: string;
      /** The person the Bot was working for. */
      personId: string;
      personName: string;
    }
  | { kind: "connected-bot"; botId: string; botName: string };

/** An artifact's record. Its content is read a version at a time. */
export type Artifact = {
  /** 128 random bits, the artifact's address everywhere. */
  id: string;
  title: string;
  kind: ArtifactKind;
  visibility: ArtifactVisibility;
  owner: { id: string; name: string };
  /** The newest version's number: v1, v2, v3. */
  latestVersion: number;
  /** The version a share link shows, or null when it follows the latest. */
  sharedVersion: number | null;
  /** The conversation the artifact was made in, when the person can open it. */
  conversationId: string | null;
  createdAt: string;
  updatedAt: string;
  /** Who made the newest version. */
  updatedBy: ArtifactAuthor;
  /** Pinned by the person asking. */
  pinned: boolean;
  /** The server's verdicts for the person asking. */
  mine: boolean;
  canEdit: boolean;
  canShare: boolean;
  /**
   * The artifact's own address on this install's artifacts host (`https://artifacts.open.bot/<id>`
   * on OpenBot Cloud). It is the share link: who it opens for is the visibility and the grants.
   */
  link: string;
};

/** One version of an artifact, as the object store keeps it. */
export type ArtifactVersion = {
  version: number;
  author: ArtifactAuthor;
  /** What changed, in the author's words. */
  note: string | null;
  createdAt: string;
  /** The version this one was restored from, when it is a restore. */
  restoredFrom: number | null;
};

/**
 * The content of one version. A typed kind is its JSON document (shared/artifacts/kinds.ts);
 * a page is its source files, which the server compiles into one file served from the artifacts host.
 */
export type ArtifactContent = unknown;

/** The source of a page: its files, the one it starts from, and the npm packages it names. */
export type PageSource = {
  files: Record<string, string>;
  entry: string;
  packages?: Record<string, string>;
};

/** Which artifacts a list asks for. */
export type ArtifactScope = "all" | "mine" | "shared" | "pinned";

export type ArtifactListFilter = {
  scope: ArtifactScope;
  kind?: ArtifactKind;
  /** What was typed in the search box, trimmed. */
  search?: string;
};

/** A version and what it held. */
export type ArtifactVersionContent = {
  version: ArtifactVersion;
  content: ArtifactContent;
};
