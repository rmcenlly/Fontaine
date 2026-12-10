import { describe, expect, it } from "vitest";
import { detectLanguage, languageHint } from "./languages";

const id = (path: string | null, line = "") => detectLanguage(path, line).id;

describe("detectLanguage", () => {
  it("uses the extension, case-insensitively, with Windows or POSIX paths", () => {
    expect(id("C:\\repo\\src\\main.TS")).toBe("typescript");
    expect(id("/repo/README.md")).toBe("markdown");
    expect(id("lib.rs")).toBe("rust");
    expect(id("App.svelte")).toBe("svelte");
    expect(id("build.ps1")).toBe("powershell");
    expect(id("a.tar.gz")).toBe("plaintext");
  });

  it("lets whole file names win over the extension", () => {
    expect(id("C:\\repo\\tsconfig.json")).toBe("jsonc");
    expect(id("package.json")).toBe("json");
    expect(id("Dockerfile")).toBe("dockerfile");
    expect(id("Dockerfile.dev")).toBe("dockerfile");
    expect(id("Makefile")).toBe("makefile");
    expect(id(".gitignore")).toBe("ini");
  });

  it("falls back to the shebang", () => {
    expect(id("deploy", "#!/bin/bash")).toBe("shell");
    expect(id("tool", "#!/usr/bin/env python3.12")).toBe("python");
    expect(id("run", "#!/usr/bin/env -S node --no-warnings")).toBe("javascript");
    expect(id(null, "\uFEFF#!/usr/bin/env pwsh")).toBe("powershell");
    expect(id("x", "#!/usr/bin/env mystery")).toBe("plaintext");
  });

  it("recognises first-line markers for untitled documents", () => {
    expect(id(null, '<?xml version="1.0"?>')).toBe("xml");
    expect(id(null, "<!DOCTYPE html>")).toBe("html");
    expect(id(null, "diff --git a/x b/x")).toBe("diff");
    expect(id(null, "hello")).toBe("plaintext");
  });

  it("prefers the extension over a contradicting shebang", () => {
    expect(id("script.py", "#!/bin/sh")).toBe("python");
  });

  it("hints at what each language covers", () => {
    expect(languageHint("typescript")).toBe(".ts .mts .cts");
    expect(languageHint("dockerfile")).toBe("Dockerfile");
    expect(languageHint("xml")).toBe(".xml .xaml .csproj .props …");
    expect(languageHint("plaintext")).toBe(".txt .text .log");
  });

  it("gives a status bar label", () => {
    expect(detectLanguage("x.jsonc").label).toBe("JSON with Comments");
    expect(detectLanguage(null).label).toBe("Plain Text");
  });
});
