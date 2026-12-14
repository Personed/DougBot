/**
 * What the client's page of the approval portal reads from `/p/api/<token>` (docs/adr/doug-0105-client-portal-loop.md
 * §4, `clientPageData` in packages/engine/src/portal-client-page.ts): the team's name, the client, every post with its
 * versions, marks and history, and the client's notices. Files are read by id through the same link (`PortalFiles`).
 */

export type PostType = "carousel" | "reel" | "story" | "image";

export type PostStatus =
  | "sent"
  | "seen"
  | "approved"
  | "adjust_requested"
  | "adjusting"
  | "adjusted"
  | "scheduled"
  | "published";

export interface PostMedia {
  id: string;
  kind: "image" | "video" | "file";
  name: string;
}

export interface PostVersion {
  version: number;
  at: string;
  /** What the team changed, in their words. */
  note: string | null;
  media: PostMedia[];
  /** A reel's still, shown before it plays. */
  cover: string | null;
}

/** A point the client marked: a spot of a slide, a second of a video, or the whole post. */
export interface PostMark {
  id: string;
  version: number;
  page: number | null;
  x: number | null;
  y: number | null;
  atSeconds: number | null;
  text: string;
  voice: { seconds: number; wave: number[]; transcription: "pending" | "done" | "failed" } | null;
  attachments: { id: string; name: string; contentType: string; size: number }[];
  links: string[];
  /** Null while it is the client's draft, not sent yet. */
  sentAt: string | null;
  at: string;
  by: "client" | "team";
}

export type HistoryKind = "sent" | "seen" | "adjust_requested" | "new_version" | "approved" | "scheduled" | "published";

export interface HistoryEntry {
  id: string;
  kind: HistoryKind;
  at: string;
  version: number;
  /** The client's own name, or null for the team. */
  by: string | null;
  text: string | null;
}

export interface ClientPost {
  id: string;
  title: string;
  type: PostType;
  status: PostStatus;
  caption: string;
  version: number;
  versions: PostVersion[];
  marks: PostMark[];
  history: HistoryEntry[];
  scheduledFor: string | null;
  publishedAt: string | null;
  postUrl: string | null;
  updatedAt: string;
  can: { mark: boolean; approve: boolean };
}

export type NoticeKind = "new_post" | "request_received" | "new_version" | "published";

export interface ClientNotice {
  id: string;
  kind: NoticeKind;
  postId: string;
  version: number;
  at: string;
  read: boolean;
}

export interface ClientPortalData {
  /** The team's own name: whoever sent the work. */
  team: { name: string };
  client: { name: string; handle: string; logo: boolean };
  posts: ClientPost[];
  notices: ClientNotice[];
  /** The server's own source archive, when it offers it (docs/adr/doug-0125-source-offer.md). */
  source?: string | null;
}

/** Where the page reads a file: a post's, a mark's, a post's download, the client's logo. */
export interface PortalFiles {
  media: (id: string) => string;
  mark: (noteId: string, fileId: string) => string;
  download: (postId: string) => string;
  logo: string | null;
}

export interface MarkInput {
  version: number;
  page?: number | null;
  x?: number | null;
  y?: number | null;
  atSeconds?: number | null;
  text: string;
  voice?: { blob: Blob; fileName: string; seconds: number; wave: number[] } | null;
  files: File[];
  links: string[];
}

/** What the client does on the page; each answers when the page's data is fresh again. */
export interface PortalActions {
  open: (postId: string) => Promise<void>;
  mark: (postId: string, input: MarkInput) => Promise<void>;
  unmark: (noteId: string) => Promise<void>;
  send: (postId: string) => Promise<void>;
  request: (postId: string, input: { version: number; text: string; files: File[]; links: string[] }) => Promise<void>;
  approve: (postId: string, version: number) => Promise<void>;
  readNotices: (ids: string[] | "all") => Promise<void>;
}
