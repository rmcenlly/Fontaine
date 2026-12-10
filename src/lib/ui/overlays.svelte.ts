/** Shared UI state for dialogs, notifications and the index-card quick pick. */

export interface DialogButton<T = string> {
  label: string;
  value: T;
  primary?: boolean;
  danger?: boolean;
}

interface DialogRequest {
  title: string;
  message: string;
  detail?: string;
  buttons: DialogButton[];
  cancelValue: string;
  resolve: (v: string) => void;
}

export const dialog = $state({ current: null as DialogRequest | null });

/** Promise-based modal confirmation. Escape resolves with `cancelValue`. */
export function confirmDialog(opts: { title: string; message: string; detail?: string; buttons: DialogButton[]; cancelValue?: string }): Promise<string> {
  return new Promise((resolve) => {
    dialog.current = {
      ...opts,
      cancelValue: opts.cancelValue ?? "cancel",
      resolve: (v) => {
        dialog.current = null;
        resolve(v);
      },
    };
  });
}

export interface Note {
  id: number;
  kind: "info" | "error";
  message: string;
  action?: { label: string; run: () => void };
}

export const notes = $state({ list: [] as Note[] });
let noteId = 0;

export function notify(message: string, kind: Note["kind"] = "info", action?: Note["action"]) {
  const id = ++noteId;
  notes.list.push({ id, kind, message, action });
  setTimeout(() => dismiss(id), kind === "error" ? 9000 : 4000);
}

export function dismiss(id: number) {
  notes.list = notes.list.filter((n) => n.id !== id);
}

/* ---------- Quick pick (index cards) ---------- */

export interface PickItem {
  id: string;
  label: string;
  /** Mono tag column: file type, command category, line number. */
  tag?: string;
  /** Secondary text that follows the label (path, description). */
  detail?: string;
  /** Key binding, right-aligned. */
  keys?: string;
  /** Precomputed highlight positions in `label` (from a remote matcher); skips local filtering. */
  labelHits?: number[];
  /** Extra text matched by the filter but not shown. */
  keywords?: string;
  dim?: boolean;
}

export interface QuickPickOptions {
  /** Brass meta label, e.g. "ACQUIRE" or "COMMANDS". */
  title: string;
  placeholder: string;
  hint?: string;
  items: PickItem[] | ((query: string) => PickItem[]);
  /**
   * Remote matching (Acquire over the workspace index). When it returns a result for a query, its
   * items replace the local list as-is; return null to fall back to `items`.
   */
  search?: (query: string) => Promise<{ items: PickItem[]; total: number; matched: number; partial?: boolean } | null>;
  /** Called with the chosen item (or null for free text when `acceptQuery` is set). */
  onPick: (item: PickItem | null, query: string) => void;
  initialQuery?: string;
  initialIndex?: number;
  /** Ctrl+Tab style: accept on Ctrl release. */
  holdKey?: "Control";
  acceptQuery?: boolean;
  /** Countable noun for the meta line, e.g. "cards" or "commands". */
  noun?: string;
  /** Text shown when nothing matches. */
  empty?: string;
}

export const quickPick = $state({ current: null as QuickPickOptions | null, key: 0 });

export function openQuickPick(opts: QuickPickOptions) {
  quickPick.current = opts;
  quickPick.key++;
}

export function closeQuickPick() {
  quickPick.current = null;
}

const WORD_BREAKS = "/\\._-: ";

/** Subsequence fuzzy match. Returns matched indices (for highlighting) and a score, or null. */
export function fuzzy(query: string, text: string): { score: number; hits: number[] } | null {
  if (!query) return { score: 0, hits: [] };
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  // A literal substring beats a scattered match: highlight one run, preferring a word start.
  const bare = q.trim();
  if (bare && !bare.includes(" ")) {
    const wordStart = (i: number) => i === 0 || WORD_BREAKS.includes(t[i - 1]);
    let at = -1;
    for (let i = t.indexOf(bare); i >= 0; i = t.indexOf(bare, i + 1)) {
      if (at < 0) at = i;
      if (wordStart(i)) {
        at = i;
        break;
      }
    }
    if (at >= 0) {
      const boundary = wordStart(at);
      const score = bare.length * 7 + (boundary ? 8 : 0) - Math.min(text.length, 60) * 0.05;
      return { score, hits: Array.from(bare, (_, k) => at + k) };
    }
  }
  const hits: number[] = [];
  let score = 0;
  let ti = 0;
  let last = -2;
  for (const ch of q) {
    if (ch === " ") continue;
    const idx = t.indexOf(ch, ti);
    if (idx < 0) return null;
    hits.push(idx);
    score += idx === last + 1 ? 6 : 1;
    if (idx === 0 || "/\\._- ".includes(t[idx - 1]) || (text[idx] >= "A" && text[idx] <= "Z")) score += 4;
    last = idx;
    ti = idx + 1;
  }
  score -= Math.min(text.length, 60) * 0.05;
  return { score, hits };
}
