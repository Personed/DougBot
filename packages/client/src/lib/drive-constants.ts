/** Pure Drive route constants and filter types (zero runtime imports). */
export type DriveView = "grid" | "list";
export type DriveWho = "all" | "agents" | "people";
export type DriveGroup = "date" | "channel" | "author" | "none";
export type DriveSort = "recent" | "name" | "kind";

export const DRIVE_GROUPS: DriveGroup[] = ["date", "channel", "author", "none"];
export const DRIVE_SORTS: DriveSort[] = ["recent", "name", "kind"];

export const isDriveView = (v: unknown): v is DriveView => v === "grid" || v === "list";
