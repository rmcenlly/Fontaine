import { describe, expect, it } from "vitest";
import { fileIcon } from "./fileIcons";
import { icons } from "./icons";

describe("file icons", () => {
  it("picks by whole name, then config pattern, then extension", () => {
    expect(fileIcon("package.json")).toEqual({ icon: "package", tone: "data" });
    expect(fileIcon("package-lock.json").icon).toBe("fileLock");
    expect(fileIcon("tsconfig.json").icon).toBe("fileCog");
    expect(fileIcon("vite.config.ts").icon).toBe("fileCog");
    expect(fileIcon(".prettierrc").icon).toBe("fileCog");
    expect(fileIcon(".gitignore").icon).toBe("branch");
    expect(fileIcon("App.svelte")).toEqual({ icon: "fileCode", tone: "markup" });
    expect(fileIcon("main.RS").tone).toBe("code");
    expect(fileIcon("README.md")).toEqual({ icon: "fileText", tone: "doc" });
    expect(fileIcon("shot.ps1").icon).toBe("fileShell");
    expect(fileIcon("logo.png").icon).toBe("fileImage");
  });

  it("falls back to a plain file, and draws folders open or closed", () => {
    expect(fileIcon("NOTES").icon).toBe("file");
    expect(fileIcon("weird.xyz").icon).toBe("file");
    expect(fileIcon(".hidden").icon).toBe("file");
    expect(fileIcon("src", true)).toEqual({ icon: "folder", tone: "folder" });
    expect(fileIcon("src", true, true).icon).toBe("folderOpen");
  });

  it("only names icons that exist", () => {
    for (const n of ["a.ts", "a.html", "a.css", "a.json", "a.csv", "a.sql", "a.md", "a.png", "a.mp3", "a.mp4", "a.zip", "a.sh", "a.ttf", "a.pem", "a.lock", "a.diff", "Makefile", ".env"]) {
      expect(icons).toHaveProperty(fileIcon(n).icon);
    }
  });
});
