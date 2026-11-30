/**
 * Content digest for the mirror's "has anything changed?" check.
 *
 * Uses SHA-256 through WebCrypto when available (localhost and any HTTPS
 * deployment) and falls back to FNV-1a in insecure contexts, where `crypto.subtle`
 * is undefined. The fallback is weaker but only ever compared against itself.
 */
export const digestContent = async (content: string): Promise<string> => {
  const subtle = globalThis.crypto?.subtle;

  if (subtle && typeof subtle.digest === "function") {
    try {
      const bytes = new TextEncoder().encode(content);
      const digest = await subtle.digest("SHA-256", bytes);
      return Array.from(new Uint8Array(digest))
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");
    } catch {
      // jsdom and some embedded webviews expose `subtle` but not all algorithms;
      // fall through to the pure-JS digest rather than failing the sync.
    }
  }

  let hash = 0x811c9dc5;
  for (let index = 0; index < content.length; index++) {
    hash ^= content.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `fnv1a-${(hash >>> 0).toString(16)}`;
};
