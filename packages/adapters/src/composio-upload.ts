import { createHash } from "node:crypto";
import { type ComposioClient, type ComposioUpload, MailError } from "./mail";

/** Stores a file where Composio's tools read it: its key and link first, then the bytes straight to the link. */
export async function putComposioFile(
  http: typeof fetch,
  createUpload: ComposioClient["createUpload"],
  input: Omit<ComposioUpload, "md5">,
  data: Uint8Array,
): Promise<string> {
  const { key, url } = await createUpload({ ...input, md5: createHash("md5").update(data).digest("hex") });
  if (!url) return key;
  if (!/^https:\/\//i.test(url)) throw new MailError("Composio returned an upload link that is not https", false);
  let res: Response;
  try {
    res = await http(url, {
      method: "PUT",
      headers: { "content-type": input.contentType },
      body: new Uint8Array(data),
      redirect: "error",
      signal: AbortSignal.timeout(120_000),
    });
  } catch (error) {
    throw new MailError(`could not upload the file: ${error instanceof Error ? error.message : String(error)}`, true);
  }
  if (!res.ok) throw new MailError(`could not upload the file (${res.status})`, res.status >= 500);
  return key;
}
