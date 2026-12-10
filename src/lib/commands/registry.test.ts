import { describe, expect, it, vi } from "vitest";
import { handleKey, normaliseBinding, register } from "./registry.svelte";

function key(code: string, keyName: string, mods: Partial<KeyboardEvent> = {}) {
  return { code, key: keyName, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, preventDefault() {}, stopPropagation() {}, ...mods } as unknown as KeyboardEvent;
}

describe("keybindings", () => {
  it("normalises modifier order", () => {
    expect(normaliseBinding("Shift+Ctrl+P")).toEqual(["ctrl+shift+p"]);
    expect(normaliseBinding("Ctrl+K Ctrl+O")).toEqual(["ctrl+k", "ctrl+o"]);
  });

  it("runs single and chord bindings", () => {
    const palette = vi.fn();
    const openFolder = vi.fn();
    register({ id: "t.palette", title: "P", key: "Ctrl+Shift+P", run: palette }, { id: "t.folder", title: "F", key: "Ctrl+K Ctrl+O", run: openFolder });
    expect(handleKey(key("KeyP", "P", { ctrlKey: true, shiftKey: true }))).toBe(true);
    expect(palette).toHaveBeenCalledOnce();
    expect(handleKey(key("KeyK", "k", { ctrlKey: true }))).toBe(true);
    expect(openFolder).not.toHaveBeenCalled();
    expect(handleKey(key("KeyO", "o", { ctrlKey: true }))).toBe(true);
    expect(openFolder).toHaveBeenCalledOnce();
  });

  it("falls through when `when` is false", () => {
    const fn = vi.fn();
    register({ id: "t.cond", title: "C", key: "Ctrl+J", when: () => false, run: fn });
    expect(handleKey(key("KeyJ", "j", { ctrlKey: true }))).toBe(false);
    expect(fn).not.toHaveBeenCalled();
  });
});
