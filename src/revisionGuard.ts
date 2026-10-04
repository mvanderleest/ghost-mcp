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
//     field: the SHA-256 of the body Ghost returned (lexical, else mobiledoc, else html).
//   - posts_edit / pages_edit REQUIRE `content_sha256` from the caller's last read, next to
//     `updated_at`. Right before the write the server re-reads the item and refuses unless
//     BOTH still match. Nothing is kept in server memory, so it holds across processes and
//     for every reader independently.
//   - If the stored `updated_at` is less than ~1 s old, the server waits until that second has
//     passed and checks again. After that, a save by anyone else gets a later second, so
//     Ghost's own `updated_at` check catches a save that lands between our re-read and write.
import crypto from "crypto";

type Item = { id?: string; updated_at?: string; lexical?: string | null; mobiledoc?: string | null; html?: string | null };

const SETTLE_MS = 1100;

export const COLLISION_MESSAGE = "Saving failed! Someone else is editing this post.";

export function contentSha(item: Item): string {
  const body = item.lexical ?? item.mobiledoc ?? item.html ?? "";
  return crypto.createHash("sha256").update(body).digest("hex");
}

// Adds content_sha256 to one item or to every item of an array (browse results).
export function withContentSha<T>(result: T): T {
  const items = Array.isArray(result) ? result : [result];
  for (const item of items as Item[]) {
    if (item && typeof item === "object" && item.id) (item as Record<string, unknown>).content_sha256 = contentSha(item);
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
        `${COLLISION_MESSAGE} (the content changed since your read, although updated_at is still ${clientUpdatedAt}; re-read and reapply)`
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
