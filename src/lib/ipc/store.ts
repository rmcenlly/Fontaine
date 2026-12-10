import { invoke } from "@tauri-apps/api/core";

/** Small text files in the app data folder (src-tauri/src/store.rs), written atomically. */
export type StoreKind = "notes" | "backups" | "sessions";

export const storeRead = (kind: StoreKind, name: string) => invoke<string | null>("store_read", { kind, name });
export const storeWrite = (kind: StoreKind, name: string, text: string) => invoke<void>("store_write", { kind, name, text });
export const storeDelete = (kind: StoreKind, name: string) => invoke<void>("store_delete", { kind, name });
export const storeList = (kind: StoreKind) => invoke<string[]>("store_list", { kind });

/** A short random id for notes and sessions: time-ordered, safe as a file name. */
export function newStoreId(prefix: string): string {
  const rand = Math.floor(Math.random() * 36 ** 4).toString(36).padStart(4, "0");
  return `${prefix}${Date.now().toString(36)}${rand}`;
}

/** Backup file name for a path: FNV-1a (64-bit) of the case-folded path, so it's stable per file. */
export function backupName(path: string): string {
  let h = 0xcbf29ce484222325n;
  for (const ch of path.toLowerCase()) {
    h ^= BigInt(ch.codePointAt(0)!);
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return `${h.toString(16).padStart(16, "0")}.json`;
}
