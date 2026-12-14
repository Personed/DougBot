/**
 * A public link's id (docs/adr/doug-0114-marketplace-bots-skills.md, addendum 2026-12-10): 16 random bytes in base64url,
 * 22 characters, the same shape on a workspace's server and on the Marketplace feed's site.
 */
export const SHARE_ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;

export function newShareId(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url");
}

export function shareUrl(publicUrl: string, shareId: string): string {
  return `${publicUrl.replace(/\/+$/, "")}/s/${shareId}`;
}
