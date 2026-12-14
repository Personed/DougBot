/**
 * The part of live files every screen may need without opening one: the API, its queries, the events and the types.
 * The root of `@talos/client` exports only this; the socket, the room and its hooks, which load Yjs, come from
 * `@talos/client/live`, so an app that never opens a live file never loads them (docs/adr/doug-0082-iphone-leve.md).
 */
export * from "./api";
export * from "./events";
export * from "./queries";
export * from "./signals";
export * from "./types";
