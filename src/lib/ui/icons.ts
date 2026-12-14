/**
 * Icon set: Lucide (ISC licence, https://lucide.dev) imported per icon so only used paths ship,
 * plus two Fontaine originals drawn on the same 24px grid and stroke (DESIGN.md section 8).
 */
import {
  Archive,
  ArrowDown,
  ArrowDownUp,
  ArrowUp,
  Check,
  ChevronUp,
  CloudUpload,
  Columns2,
  FileText,
  FileArchive,
  FileCog,
  FileDatabase,
  FileDiff,
  FileImage,
  FileJson,
  FileKey,
  FileLock,
  FileMusic,
  FileSpreadsheet,
  FileTerminal,
  FileType,
  FileVideoCamera,
  FileCode,
  Package,
  Rows2,
  Undo2,
  CaseSensitive,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  Copy,
  Ellipsis,
  File,
  FilePlus,
  Folder,
  FolderOpen,
  FolderPlus,
  Minus,
  Pencil,
  Pin,
  Plus,
  RefreshCw,
  Regex,
  ReplaceAll,
  Search,
  SlidersHorizontal,
  Terminal,
  Trash2,
  Square,
  WholeWord,
  X,
  type IconNode,
} from "lucide";

/** Source control: a squarer branch, fork node pulled in (approved in design round 3). */
const SourceControl: IconNode = [
  ["circle", { cx: "8", cy: "18", r: "2.3" }],
  ["circle", { cx: "8", cy: "6", r: "2.3" }],
  ["circle", { cx: "16", cy: "8", r: "2.3" }],
  ["path", { d: "M8 8.3v7.4M16 10.3c0 3.6-4.5 3.4-6.6 5.9" }],
];

/** Sessions: two stacked index cards. */
const Sessions: IconNode = [
  ["rect", { x: "3.5", y: "8", width: "13", height: "11", rx: "1.5" }],
  ["path", { d: "M7.5 5h11.5a1.5 1.5 0 0 1 1.5 1.5V15" }],
];

/** Explorer: a folder drawn to match the rail's weight. */
const Explorer: IconNode = [["path", { d: "M3.5 7.5V18a1 1 0 0 0 1 1h15a1 1 0 0 0 1-1V9.5a1 1 0 0 0-1-1h-8l-2-3h-5a1 1 0 0 0-1 1z" }]];

/** Themes: a disc, right half filled (as in the approved comp). */
const Themes: IconNode = [
  ["circle", { cx: "12", cy: "12", r: "8.5" }],
  ["path", { d: "M12 3.5a8.5 8.5 0 0 1 0 17z", fill: "currentColor" }],
];

/** Restore-down: two offset squares (window control). */
const Restore: IconNode = [
  ["rect", { x: "4", y: "8", width: "12", height: "12", rx: "1" }],
  ["path", { d: "M8 8V5a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1h-3" }],
];

export const icons = {
  explorer: Explorer,
  inquire: Search,
  scm: SourceControl,
  sessions: Sessions,
  themes: Themes,
  settings: SlidersHorizontal,
  chevronDown: ChevronDown,
  chevronRight: ChevronRight,
  close: X,
  pin: Pin,
  file: File,
  newFile: FilePlus,
  folder: Folder,
  folderOpen: FolderOpen,
  copy: Copy,
  minimize: Minus,
  maximize: Square,
  restore: Restore,
  branch: SourceControl,
  ahead: ArrowUp,
  behind: ArrowDown,
  newFolder: FolderPlus,
  collapseAll: ChevronsDownUp,
  refresh: RefreshCw,
  matchCase: CaseSensitive,
  wholeWord: WholeWord,
  regex: Regex,
  replaceAll: ReplaceAll,
  more: Ellipsis,
  plus: Plus,
  rename: Pencil,
  trash: Trash2,
  minus: Minus,
  discard: Undo2,
  check: Check,
  stash: Archive,
  openFile: FileText,
  prev: ChevronUp,
  next: ChevronDown,
  sideBySide: Columns2,
  inline: Rows2,
  sync: ArrowDownUp,
  publish: CloudUpload,
  terminal: Terminal,
  // File types in the explorer (see fileIcons.ts).
  fileCode: FileCode,
  fileText: FileText,
  fileJson: FileJson,
  fileArchive: FileArchive,
  fileCog: FileCog,
  fileDatabase: FileDatabase,
  fileDiff: FileDiff,
  fileImage: FileImage,
  fileKey: FileKey,
  fileLock: FileLock,
  fileMusic: FileMusic,
  fileSheet: FileSpreadsheet,
  fileShell: FileTerminal,
  fileFont: FileType,
  fileVideo: FileVideoCamera,
  package: Package,
} satisfies Record<string, IconNode>;

export type IconName = keyof typeof icons;

/** The same icon as `Icon.svelte`, built as a DOM node for CodeMirror widgets and other plain DOM. */
export function iconElement(name: IconName, size = 14, stroke = 1.8): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  const attrs: Record<string, string> = {
    width: String(size),
    height: String(size),
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": String(stroke),
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
    focusable: "false",
  };
  for (const [k, v] of Object.entries(attrs)) svg.setAttribute(k, v);
  for (const [tag, a] of icons[name]) {
    const el = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(a)) if (k !== "key") el.setAttribute(k, String(v));
    svg.append(el);
  }
  return svg;
}
