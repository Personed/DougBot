import { ARTIFACT_LIMITS } from "../../../artifacts";
import { cutText } from "../../../format";
import { untrustedBlock } from "../../../untrusted";
import { json, NativeError, type NativeTool, str } from "../types";
import { GOOGLE_DRIVE_FILE_SCOPE, GOOGLE_DRIVE_SCOPE, googleCall, toGoogleNativeError } from "./oauth";

const DRIVE_API = "https://www.googleapis.com/drive/v3";
const DRIVE_UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";
const FOLDER_MIME = "application/vnd.google-apps.folder";
const TEXT_READ_BYTES = 5 * 1024 * 1024;
/** Resumable upload chunk size: 8 MiB (multiple of 256 KiB as Google Drive requires). */
const CHUNK_BYTES = 8 * 1024 * 1024;
const MAX_TEXT_OUT = 40_000;
const FILE_FIELDS = "id,name,mimeType,size,modifiedTime,parents,webViewLink,trashed,owners(displayName,emailAddress)";

const requiredDrive = [GOOGLE_DRIVE_SCOPE, GOOGLE_DRIVE_FILE_SCOPE] as const;

const EXPORT_TARGETS: Record<string, { mimeType: string; fallbackMimeType?: string; ext: string }> = {
  "application/vnd.google-apps.document": { mimeType: "text/markdown", fallbackMimeType: "text/plain", ext: ".md" },
  "application/vnd.google-apps.spreadsheet": { mimeType: "text/csv", ext: ".csv" },
  "application/vnd.google-apps.presentation": { mimeType: "text/plain", ext: ".txt" },
  "application/vnd.google-apps.drawing": { mimeType: "image/png", ext: ".png" },
};

function isTextMime(mime: string) {
  const base = mime.split(";")[0]?.trim().toLowerCase() ?? "";
  return (
    base.startsWith("text/") ||
    base === "application/json" ||
    base === "application/xml" ||
    base === "application/javascript" ||
    base === "image/svg+xml"
  );
}

const quoteDrive = (s: string) => `'${s.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

async function resumableUpload(
  call: Parameters<NativeTool["run"]>[1],
  options: {
    fileId?: string;
    metadata: Record<string, unknown>;
    contentType: string;
    bytes: Uint8Array;
  },
): Promise<Record<string, unknown>> {
  const token = call.secret.accessToken;
  if (!token) throw new NativeError("connector.needs_reconnect", "The Google Workspace sign-in is missing.");
  const target = options.fileId
    ? `${DRIVE_UPLOAD}/${encodeURIComponent(options.fileId)}?uploadType=resumable&supportsAllDrives=true&fields=${encodeURIComponent(FILE_FIELDS)}`
    : `${DRIVE_UPLOAD}?uploadType=resumable&supportsAllDrives=true&fields=${encodeURIComponent(FILE_FIELDS)}`;
  let start: Response;
  try {
    start = await call.http(target, {
      method: options.fileId ? "PATCH" : "POST",
      signal: AbortSignal.timeout(60_000),
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json; charset=UTF-8",
        "x-upload-content-type": options.contentType,
        "x-upload-content-length": String(options.bytes.byteLength),
      },
      body: JSON.stringify(options.metadata),
    });
  } catch {
    throw new NativeError("connector.failed", "Google Drive didn't answer while starting the upload.");
  }
  if (!start.ok) throw await toGoogleNativeError(start, true);
  const uploadUrl = start.headers.get("location");
  if (!uploadUrl) {
    return (await start.json().catch(() => ({}))) as Record<string, unknown>;
  }

  const total = options.bytes.byteLength;
  if (total === 0) {
    let done: Response;
    try {
      done = await call.http(uploadUrl, {
        method: "PUT",
        signal: AbortSignal.timeout(60_000),
        headers: { "content-type": options.contentType, "content-length": "0" },
        body: new Uint8Array(0),
      });
    } catch {
      throw new NativeError("connector.unknown_result", "Google Drive didn't finish the upload in time.");
    }
    if (!done.ok) throw await toGoogleNativeError(done, true);
    return (await done.json().catch(() => ({}))) as Record<string, unknown>;
  }

  let offset = 0;
  let lastRes: Response | null = null;
  while (offset < total) {
    const end = Math.min(offset + CHUNK_BYTES, total);
    const slice = options.bytes.subarray(offset, end);
    let res: Response;
    try {
      res = await call.http(uploadUrl, {
        method: "PUT",
        signal: AbortSignal.timeout(60_000),
        headers: {
          "content-type": options.contentType,
          "content-length": String(slice.byteLength),
          "content-range": `bytes ${offset}-${end - 1}/${total}`,
        },
        body: slice,
      });
    } catch {
      throw new NativeError("connector.unknown_result", "Google Drive didn't answer in time during upload.");
    }
    lastRes = res;
    if (res.status === 308) {
      offset = end;
      continue;
    }
    if (!res.ok) throw await toGoogleNativeError(res, true);
    return (await res.json().catch(() => ({}))) as Record<string, unknown>;
  }
  return (lastRes ? await lastRes.json().catch(() => ({})) : {}) as Record<string, unknown>;
}

export const driveTools: Record<string, NativeTool> = {
  drive_search: {
    description: "Search Google Drive files and folders across My Drive and Shared Drives.",
    external: true,
    requiredOAuthScopes: requiredDrive,
    input: {
      properties: {
        query: {
          type: "string",
          maxLength: 1000,
          description: "Google Drive query (`name contains 'x'`) or plain keywords.",
        },
        mime_type: { type: "string", maxLength: 200 },
        folder_id: { type: "string", maxLength: 300 },
        include_trashed: { type: "boolean" },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Default 20." },
        page_token: { type: "string", maxLength: 500 },
      },
    },
    async run(input, call) {
      const clauses: string[] = [];
      if (input.include_trashed !== true) clauses.push("trashed = false");
      if (str(input.folder_id).trim()) clauses.push(`${quoteDrive(str(input.folder_id).trim())} in parents`);
      if (str(input.mime_type).trim()) clauses.push(`mimeType = ${quoteDrive(str(input.mime_type).trim())}`);
      const rawQ = str(input.query).trim();
      if (rawQ) {
        const looksLikeDriveQuery = /\b(=|!=|contains|in parents|fullText|mimeType|trashed)\b/i.test(rawQ);
        clauses.push(
          looksLikeDriveQuery
            ? `(${rawQ})`
            : `(name contains ${quoteDrive(rawQ)} or fullText contains ${quoteDrive(rawQ)})`,
        );
      }
      const params = new URLSearchParams({
        q: clauses.join(" and "),
        supportsAllDrives: "true",
        includeItemsFromAllDrives: "true",
        pageSize: String(Math.min(Math.max(Number(input.limit) || 20, 1), 100)),
        fields: `nextPageToken,files(${FILE_FIELDS})`,
      });
      if (str(input.page_token)) params.set("pageToken", str(input.page_token));
      const data = await googleCall<{ files?: Record<string, unknown>[]; nextPageToken?: string }>(
        call,
        `${DRIVE_API}/files?${params}`,
      );
      const files = data.files ?? [];
      return {
        content: untrustedBlock(
          "google drive search",
          JSON.stringify({ files, nextPageToken: data.nextPageToken ?? null }, null, 2),
          MAX_TEXT_OUT,
        ),
        data: { count: files.length, nextPageToken: data.nextPageToken ?? null },
      };
    },
  },

  drive_get_file: {
    description: "Get metadata for a Google Drive file or folder by id.",
    external: true,
    requiredOAuthScopes: requiredDrive,
    input: {
      properties: { file_id: { type: "string", minLength: 1, maxLength: 300 } },
      required: ["file_id"],
    },
    async run(input, call) {
      const params = new URLSearchParams({ supportsAllDrives: "true", fields: FILE_FIELDS });
      const file = await googleCall<Record<string, unknown>>(
        call,
        `${DRIVE_API}/files/${encodeURIComponent(str(input.file_id))}?${params}`,
      );
      return {
        content: untrustedBlock("google drive metadata", JSON.stringify(file, null, 2), MAX_TEXT_OUT),
        data: { fileId: file.id, mimeType: file.mimeType },
      };
    },
  },

  drive_read_file: {
    description:
      "Read a Google Drive file: exports Docs as Markdown, Sheets as CSV and Slides as plain text; returns text files directly and saves binaries (PDF, Office, images) to TALOS Drive.",
    external: true,
    requiredOAuthScopes: requiredDrive,
    input: {
      properties: {
        file_id: { type: "string", minLength: 1, maxLength: 300 },
        max_chars: { type: "integer", minimum: 100, maximum: 40000 },
      },
      required: ["file_id"],
    },
    async run(input, call) {
      const fileId = encodeURIComponent(str(input.file_id));
      const meta = await googleCall<{
        id?: string;
        name?: string;
        mimeType?: string;
        size?: string;
        webViewLink?: string;
      }>(call, `${DRIVE_API}/files/${fileId}?supportsAllDrives=true&fields=${encodeURIComponent(FILE_FIELDS)}`);
      const name = meta.name || str(input.file_id);
      const mimeType = meta.mimeType || "application/octet-stream";
      const maxChars = Math.min(Math.max(Number(input.max_chars) || MAX_TEXT_OUT, 100), MAX_TEXT_OUT);
      const exp = EXPORT_TARGETS[mimeType];

      if (exp) {
        if (mimeType === "application/vnd.google-apps.drawing") {
          const bytes = await googleCall<Uint8Array>(
            call,
            `${DRIVE_API}/files/${fileId}/export?mimeType=${encodeURIComponent(exp.mimeType)}`,
            {},
            { responseType: "bytes", maxBytes: ARTIFACT_LIMITS.heldFileBytes },
          );
          if (!call.saveFile) throw new NativeError("connector.failed", "TALOS Drive isn't available to save exports.");
          const saved = await call.saveFile({
            title: `${name}${exp.ext}`,
            name: `${name}${exp.ext}`,
            bytes,
            contentType: exp.mimeType,
            note: `Exported from Google Drive (${meta.id})`,
          });
          return {
            content: `Saved Google Drawing "${name}" to Drive as file ${saved.id}. ${saved.reach}`,
            data: { fileId: meta.id, artifactId: saved.id, mimeType: exp.mimeType },
            ...(saved.images?.length ? { images: saved.images } : {}),
          };
        }
        let text: string;
        let usedMime = exp.mimeType;
        try {
          text = await googleCall<string>(
            call,
            `${DRIVE_API}/files/${fileId}/export?mimeType=${encodeURIComponent(exp.mimeType)}`,
            {},
            { responseType: "text", maxBytes: TEXT_READ_BYTES },
          );
        } catch (err) {
          if (!exp.fallbackMimeType || !(err instanceof NativeError) || err.code !== "connector.refused") throw err;
          usedMime = exp.fallbackMimeType;
          text = await googleCall<string>(
            call,
            `${DRIVE_API}/files/${fileId}/export?mimeType=${encodeURIComponent(exp.fallbackMimeType)}`,
            {},
            { responseType: "text", maxBytes: TEXT_READ_BYTES },
          );
        }
        const shown = text.length > maxChars ? `${cutText(text, maxChars)}\n[… truncated at ${maxChars} chars]` : text;
        return {
          content: `${name} (${usedMime}):\n${untrustedBlock(`google drive ${name}`, shown, MAX_TEXT_OUT + 500)}`,
          data: { fileId: meta.id, mimeType: usedMime, truncated: text.length > maxChars },
        };
      }

      const declaredSize = meta.size ? Number(meta.size) : 0;
      if (isTextMime(mimeType) && declaredSize <= TEXT_READ_BYTES) {
        const text = await googleCall<string>(
          call,
          `${DRIVE_API}/files/${fileId}?alt=media&supportsAllDrives=true`,
          {},
          { responseType: "text", maxBytes: TEXT_READ_BYTES },
        );
        const shown = text.length > maxChars ? `${cutText(text, maxChars)}\n[… truncated at ${maxChars} chars]` : text;
        return {
          content: `${name} (${mimeType}):\n${untrustedBlock(`google drive ${name}`, shown, MAX_TEXT_OUT + 500)}`,
          data: { fileId: meta.id, mimeType, truncated: text.length > maxChars },
        };
      }

      if (declaredSize > ARTIFACT_LIMITS.heldFileBytes) {
        throw new NativeError(
          "connector.refused",
          `${name} is ${declaredSize} bytes, above the ${Math.floor(ARTIFACT_LIMITS.heldFileBytes / 1024 / 1024)} MB download limit.`,
        );
      }
      const bytes = await googleCall<Uint8Array>(
        call,
        `${DRIVE_API}/files/${fileId}?alt=media&supportsAllDrives=true`,
        {},
        { responseType: "bytes", maxBytes: ARTIFACT_LIMITS.heldFileBytes },
      );
      if (!call.saveFile) throw new NativeError("connector.failed", "TALOS Drive isn't available to save this file.");
      const saved = await call.saveFile({
        title: name,
        name,
        bytes,
        contentType: mimeType,
        note: `Downloaded from Google Drive (${meta.id})`,
      });
      const preview =
        saved.text === undefined
          ? ""
          : `\n${untrustedBlock(`google drive ${name}`, cutText(saved.text, maxChars), MAX_TEXT_OUT + 500)}`;
      return {
        content: `Saved "${name}" to Drive as file ${saved.id} (untrusted content from Google Drive). ${saved.reach}${saved.note ? ` ${saved.note}` : ""}${preview}`,
        data: { fileId: meta.id, artifact: { id: saved.id, title: saved.title }, mimeType },
        ...(saved.images?.length ? { images: saved.images } : {}),
      };
    },
  },

  drive_list_comments: {
    description: "List comments on a Google Drive file.",
    external: true,
    requiredOAuthScopes: requiredDrive,
    input: {
      properties: {
        file_id: { type: "string", minLength: 1, maxLength: 300 },
        limit: { type: "integer", minimum: 1, maximum: 100 },
      },
      required: ["file_id"],
    },
    async run(input, call) {
      const params = new URLSearchParams({
        pageSize: String(Math.min(Math.max(Number(input.limit) || 20, 1), 100)),
        fields:
          "comments(id,content,resolved,createdTime,author(displayName,emailAddress),replies(id,content,createdTime,author(displayName,emailAddress)))",
      });
      const data = await googleCall<{ comments?: unknown[] }>(
        call,
        `${DRIVE_API}/files/${encodeURIComponent(str(input.file_id))}/comments?${params}`,
      );
      const comments = data.comments ?? [];
      return {
        content: untrustedBlock("google drive comments", JSON.stringify(comments, null, 2), MAX_TEXT_OUT),
        data: { count: comments.length },
      };
    },
  },

  drive_create_file: {
    description:
      "Create or upload a file in Google Drive from inline text/Markdown/CSV content or an existing TALOS Drive file (`artifact_id`).",
    requiredOAuthScopes: requiredDrive,
    input: {
      properties: {
        name: { type: "string", minLength: 1, maxLength: 255 },
        content: { type: "string", maxLength: 5_000_000, description: "Inline text content." },
        artifact_id: { type: "string", minLength: 1, maxLength: 128, description: "TALOS Drive file id to upload." },
        mime_type: {
          type: "string",
          maxLength: 200,
          description: "Target Google Drive mimeType (e.g. 'application/vnd.google-apps.document').",
        },
        source_mime_type: {
          type: "string",
          maxLength: 200,
          description: "Mime type of uploaded content when converting to a Google Doc/Sheet.",
        },
        folder_id: { type: "string", maxLength: 300 },
        description: { type: "string", maxLength: 2000 },
      },
      required: ["name"],
    },
    async run(input, call) {
      const name = str(input.name).trim();
      const metadata: Record<string, unknown> = { name };
      if (str(input.mime_type)) metadata.mimeType = str(input.mime_type);
      if (str(input.folder_id)) metadata.parents = [str(input.folder_id)];
      if (str(input.description)) metadata.description = str(input.description);

      let bytes: Uint8Array;
      let contentType: string;
      if (str(input.artifact_id)) {
        const f = await call.file(str(input.artifact_id));
        bytes = f.bytes;
        contentType = str(input.source_mime_type) || f.contentType || "application/octet-stream";
      } else {
        bytes = new TextEncoder().encode(str(input.content));
        contentType =
          str(input.source_mime_type) ||
          (str(input.mime_type) === "application/vnd.google-apps.document"
            ? "text/markdown"
            : str(input.mime_type) === "application/vnd.google-apps.spreadsheet"
              ? "text/csv"
              : str(input.mime_type) || "text/plain");
      }
      const created = await resumableUpload(call, { metadata, contentType, bytes });
      return json(created);
    },
  },

  drive_update_file: {
    description: "Update a Google Drive file's metadata and/or contents (inline `content` or `artifact_id`).",
    requiredOAuthScopes: requiredDrive,
    input: {
      properties: {
        file_id: { type: "string", minLength: 1, maxLength: 300 },
        name: { type: "string", maxLength: 255 },
        content: { type: "string", maxLength: 5_000_000 },
        artifact_id: { type: "string", maxLength: 128 },
        mime_type: { type: "string", maxLength: 200 },
        description: { type: "string", maxLength: 2000 },
      },
      required: ["file_id"],
    },
    async run(input, call) {
      const fileId = str(input.file_id);
      const metadata: Record<string, unknown> = {};
      if (input.name !== undefined) metadata.name = str(input.name);
      if (input.description !== undefined) metadata.description = str(input.description);
      if (input.mime_type !== undefined) metadata.mimeType = str(input.mime_type);

      if (str(input.artifact_id) || input.content !== undefined) {
        let bytes: Uint8Array;
        let contentType: string;
        if (str(input.artifact_id)) {
          const f = await call.file(str(input.artifact_id));
          bytes = f.bytes;
          contentType = str(input.mime_type) || f.contentType || "application/octet-stream";
        } else {
          bytes = new TextEncoder().encode(str(input.content));
          contentType = str(input.mime_type) || "text/plain";
        }
        const updated = await resumableUpload(call, { fileId, metadata, contentType, bytes });
        return json(updated);
      }
      const updated = await googleCall(
        call,
        `${DRIVE_API}/files/${encodeURIComponent(fileId)}?supportsAllDrives=true&fields=${encodeURIComponent(FILE_FIELDS)}`,
        { method: "PATCH", body: JSON.stringify(metadata) },
        { writes: true },
      );
      return json(updated);
    },
  },

  drive_create_folder: {
    description: "Create a folder in Google Drive.",
    requiredOAuthScopes: requiredDrive,
    input: {
      properties: {
        name: { type: "string", minLength: 1, maxLength: 255 },
        parent_id: { type: "string", maxLength: 300 },
      },
      required: ["name"],
    },
    async run(input, call) {
      const body: Record<string, unknown> = { name: str(input.name).trim(), mimeType: FOLDER_MIME };
      if (str(input.parent_id)) body.parents = [str(input.parent_id)];
      const created = await googleCall(
        call,
        `${DRIVE_API}/files?supportsAllDrives=true&fields=${encodeURIComponent(FILE_FIELDS)}`,
        { method: "POST", body: JSON.stringify(body) },
        { writes: true },
      );
      return json(created);
    },
  },

  drive_move_file: {
    description: "Move a Google Drive file into a different folder.",
    requiredOAuthScopes: requiredDrive,
    input: {
      properties: {
        file_id: { type: "string", minLength: 1, maxLength: 300 },
        target_folder_id: { type: "string", minLength: 1, maxLength: 300 },
        remove_parents: { type: "array", items: { type: "string", maxLength: 300 }, maxItems: 20 },
      },
      required: ["file_id", "target_folder_id"],
    },
    async run(input, call) {
      const fileId = encodeURIComponent(str(input.file_id));
      let remove = Array.isArray(input.remove_parents)
        ? input.remove_parents.filter((x): x is string => typeof x === "string" && x.length > 0)
        : null;
      if (!remove) {
        const meta = await googleCall<{ parents?: string[] }>(
          call,
          `${DRIVE_API}/files/${fileId}?supportsAllDrives=true&fields=parents`,
        );
        remove = meta.parents ?? [];
      }
      const params = new URLSearchParams({
        supportsAllDrives: "true",
        addParents: str(input.target_folder_id),
        fields: FILE_FIELDS,
      });
      if (remove.length > 0) params.set("removeParents", remove.join(","));
      const moved = await googleCall(
        call,
        `${DRIVE_API}/files/${fileId}?${params}`,
        { method: "PATCH", body: "{}" },
        { writes: true },
      );
      return json(moved);
    },
  },

  drive_comment: {
    description: "Add a comment to a Google Drive file.",
    requiredOAuthScopes: requiredDrive,
    input: {
      properties: {
        file_id: { type: "string", minLength: 1, maxLength: 300 },
        content: { type: "string", minLength: 1, maxLength: 8000 },
      },
      required: ["file_id", "content"],
    },
    async run(input, call) {
      const created = await googleCall(
        call,
        `${DRIVE_API}/files/${encodeURIComponent(str(input.file_id))}/comments?fields=id,content,createdTime`,
        { method: "POST", body: JSON.stringify({ content: str(input.content) }) },
        { writes: true },
      );
      return json(created);
    },
  },

  drive_share_file: {
    description:
      "Grant access to a Google Drive file (share with a user, group, domain or anyone). Always asks a person every time.",
    requiredOAuthScopes: requiredDrive,
    input: {
      properties: {
        file_id: { type: "string", minLength: 1, maxLength: 300 },
        role: { type: "string", enum: ["reader", "commenter", "writer"] },
        type: { type: "string", enum: ["user", "group", "domain", "anyone"] },
        email_address: { type: "string", maxLength: 320 },
        domain: { type: "string", maxLength: 200 },
        send_notification_email: { type: "boolean" },
        message: { type: "string", maxLength: 1000 },
      },
      required: ["file_id", "role", "type"],
    },
    async run(input, call) {
      const params = new URLSearchParams({ supportsAllDrives: "true", fields: "id,type,role,emailAddress,domain" });
      if (input.send_notification_email !== undefined) {
        params.set("sendNotificationEmail", String(input.send_notification_email === true));
      }
      if (str(input.message)) params.set("emailMessage", str(input.message));
      const perm: Record<string, unknown> = {
        role: str(input.role),
        type: str(input.type),
      };
      if (str(input.email_address)) perm.emailAddress = str(input.email_address).trim();
      if (str(input.domain)) perm.domain = str(input.domain).trim();
      const created = await googleCall(
        call,
        `${DRIVE_API}/files/${encodeURIComponent(str(input.file_id))}/permissions?${params}`,
        { method: "POST", body: JSON.stringify(perm) },
        { writes: true },
      );
      return json(created);
    },
  },

  drive_trash_file: {
    description: "Move a Google Drive file to trash (or restore it when trashed=false). Always asks a person first.",
    requiredOAuthScopes: requiredDrive,
    input: {
      properties: {
        file_id: { type: "string", minLength: 1, maxLength: 300 },
        trashed: { type: "boolean", description: "Default true." },
      },
      required: ["file_id"],
    },
    async run(input, call) {
      const trashed = input.trashed !== false;
      const updated = await googleCall(
        call,
        `${DRIVE_API}/files/${encodeURIComponent(str(input.file_id))}?supportsAllDrives=true&fields=${encodeURIComponent(FILE_FIELDS)}`,
        { method: "PATCH", body: JSON.stringify({ trashed }) },
        { writes: true },
      );
      return json(updated);
    },
  },
};
