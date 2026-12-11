/** Bytes as base64 (a picture shown to a model, ADR 0196 §8). */
export const bytesToBase64 = (bytes: Uint8Array) =>
  Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
