// src/revisionGuard.ts
//
// Closes the same-second gap in Ghost's edit-collision check.
//
// Ghost refuses an edit only when the client's `updated_at` differs from the stored one
// (@tryghost/bookshelf-collision), and MySQL stores `updated_at` to the second. So when
// Morgan saves twice inside one second and an agent read between those saves, all three
// share one `updated_at` and the agent's stale write is accepted, losing Morgan's edit.
//
// The guard, applied before every posts_edit / pages_edit:
//   1. Remember a hash of the content each read returned, keyed by id + updated_at.
//   2. Re-read the item right before the write. Refuse if updated_at moved (Ghost would
//      too) or if the content no longer hashes to what the caller read at that updated_at.
//   3. If the stored updated_at is less than ~1 s old, wait until that second has passed and
//      check again. After that, any new save by someone else gets a later second, so
//      Ghost's own check catches a save that lands between our re-read and our write.
// Edits whose updated_at was never read through this server skip step 2 (no hash to compare)
// but still get steps 1 and 3.
import crypto from "crypto";

type Item = { id?: string; updated_at?: string; lexical?: string | null; mobiledoc?: string | null; html?: string | null };

const seen = new Map<string, string>();
const MAX_SEEN = 2000;
const SETTLE_MS = 1100;

export const COLLISION_MESSAGE = "Saving failed! Someone else is editing this post.";

function contentHash(item: Item): string {
  const body = item.lexical ?? item.mobiledoc ?? item.html ?? "";
  return crypto.createHash("sha256").update(body).digest("hex");
}

// Record what a caller has seen. Accepts one item or an array (browse results).
export function remember(result: unknown): void {
  const items = Array.isArray(result) ? result : [result];
  for (const item of items as Item[]) {
    if (!item || !item.id || !item.updated_at) continue;
    if (seen.size >= MAX_SEEN) seen.delete(seen.keys().next().value as string);
    seen.set(`${item.id}@${item.updated_at}`, contentHash(item));
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class RevisionGuardError extends Error {}

// readCurrent must return the item in the same format the caller's read returned
// (the SDK default, which includes lexical).
export async function guardEdit(id: string, clientUpdatedAt: string, readCurrent: () => Promise<Item>): Promise<void> {
  const key = `${id}@${clientUpdatedAt}`;
  const expected = seen.get(key);

  const check = async (): Promise<Item> => {
    const current = await readCurrent();
    if (current.updated_at !== clientUpdatedAt) {
      throw new RevisionGuardError(
        `${COLLISION_MESSAGE} (updated_at is now ${current.updated_at}, you sent ${clientUpdatedAt}; re-read and reapply)`
      );
    }
    if (expected && contentHash(current) !== expected) {
      throw new RevisionGuardError(
        `${COLLISION_MESSAGE} (content changed within the same second as your read, updated_at ${clientUpdatedAt}; re-read and reapply)`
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
