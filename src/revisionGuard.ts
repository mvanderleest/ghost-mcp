// src/revisionGuard.ts
//
// Closes the same-second gap in Ghost's edit-collision check.
//
// Ghost refuses an edit only when the client's `updated_at` differs from the stored one
// (@tryghost/bookshelf-collision), and MySQL stores `updated_at` to the second. So when
// Morgan saves twice inside one second and an agent read between those saves, all three
// share one `updated_at` and the agent's stale write is accepted, losing Morgan's edit.
//
// The fix is a second, content-based token that the caller carries:
//   - Every post/page this server returns (read, browse, add, edit) gets a `content_sha256`
//     field: a SHA-256 fingerprint of the body (lexical, else mobiledoc, else html) AND every
//     field an agent can write through posts_edit/pages_edit: title, slug, status, excerpt,
//     tags, authors, feature image, meta/OG/Twitter fields, code injection, canonical URL,
//     visibility, publish time, newsletter/email settings (FINGERPRINT_FIELDS below).
//     A same-second change to any of them changes the fingerprint (review r2 finding 2).
//   - posts_edit / pages_edit REQUIRE `content_sha256` from the caller's last read, next to
//     `updated_at`. Right before the write the server re-reads the item and refuses unless
//     BOTH still match. Nothing is kept in server memory, so it holds across processes and
//     for every reader independently.
//   - If the stored `updated_at` is less than ~1 s old, the server waits until that second has
//     passed and checks again. After that, a save by anyone else gets a later second, so
//     Ghost's own `updated_at` check catches a save that lands between our re-read and write.
import crypto from "crypto";

type Item = Record<string, unknown> & { id?: string; updated_at?: string };

// Scalar fields covered by the fingerprint: every mutable field posts_edit/pages_edit accept
// (src/tools/posts.ts postMutableFields, src/tools/pages.ts) plus read-only email fields that a
// staff save can change. Missing fields count as null, so posts and pages share one list.
const FINGERPRINT_FIELDS = [
  "title", "slug", "status", "visibility", "featured", "published_at", "custom_excerpt",
  "feature_image", "feature_image_alt", "feature_image_caption", "custom_template",
  "meta_title", "meta_description", "og_image", "og_title", "og_description",
  "twitter_image", "twitter_title", "twitter_description",
  "codeinjection_head", "codeinjection_foot", "canonical_url",
  "email_only", "email_subject", "email_segment",
] as const;

const ids = (v: unknown): string[] =>
  Array.isArray(v) ? v.map((x) => (x && typeof x === "object" ? String((x as { id?: unknown }).id) : String(x))) : [];

const SETTLE_MS = 1100;

export const COLLISION_MESSAGE = "Saving failed! Someone else is editing this post.";

export function contentSha(item: Item): string {
  const canonical = {
    body: item.lexical ?? item.mobiledoc ?? item.html ?? "",
    fields: FINGERPRINT_FIELDS.map((f) => [f, item[f] ?? null]),
    tags: ids(item.tags),
    authors: ids(item.authors),
    tiers: ids(item.tiers),
    newsletter: item.newsletter && typeof item.newsletter === "object" ? (item.newsletter as { id?: unknown }).id ?? null : item.newsletter ?? null,
  };
  return crypto.createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

// Adds content_sha256 to one item or to every item of an array (browse results).
export function withContentSha<T>(result: T): T {
  const items = Array.isArray(result) ? result : [result];
  for (const item of items as Item[]) {
    if (item && typeof item === "object" && item.id) item.content_sha256 = contentSha(item);
  }
  return result;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// readCurrent must return the item in the same format the caller's read returned
// (the SDK default, which includes lexical).
export async function guardEdit(
  id: string,
  clientUpdatedAt: string,
  clientSha: string,
  readCurrent: () => Promise<Item>
): Promise<void> {
  const check = async (): Promise<Item> => {
    const current = await readCurrent();
    if (current.updated_at !== clientUpdatedAt) {
      throw new Error(
        `${COLLISION_MESSAGE} (updated_at is now ${current.updated_at}, you sent ${clientUpdatedAt}; re-read and reapply)`
      );
    }
    if (contentSha(current) !== clientSha) {
      throw new Error(
        `${COLLISION_MESSAGE} (the post changed since your read (body or metadata), although updated_at is still ${clientUpdatedAt}; re-read and reapply)`
      );
    }
    return current;
  };

  const current = await check();
  const age = Date.now() - Date.parse(current.updated_at as string);
  if (age < SETTLE_MS) {
    await sleep(SETTLE_MS - age);
    await check();
  }
}
