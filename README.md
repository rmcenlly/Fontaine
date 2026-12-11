# Fontaine

A fast, quiet text editor for Windows, built with Tauri 2, Svelte 5, CodeMirror 6 and Rust. It
has a file explorer, project search (Inquire), quick open (Acquire), Git, Markdown and HTML
previews, a PDF viewer and an integrated terminal (Ctrl+J).

## Download

Every push to `main` builds Fontaine for Windows and macOS (the
[Build workflow](.github/workflows/build.yml)):

- **Builds from `main`:** open the workflow run under **Actions** and download the artifacts.
  - `fontaine-windows` has the installer and `fontaine-explorer.cer`.
  - `fontaine-macos` has the `.dmg`.
- **Releases:** pushing a `v*` tag (for example `v0.2.0`) also makes a draft GitHub release with
  the same files. Publish it from the **Releases** page.

## Install on Windows

1. Run `Fontaine_<version>_x64-setup.exe`.
   - It installs for your user only, into `%LOCALAPPDATA%\Fontaine`, and doesn't need admin.
   - Builds aren't code-signed, so SmartScreen may warn you. Choose **More info**, then **Run
     anyway**.
2. Fontaine adds itself to Explorer:
   - **Open with Fontaine** on files.
   - **Open folder in Fontaine** on folders and on a folder's empty background.
   - An entry in **Open with** for text and source files.

On Windows 10 these entries are in the right-click menu straight away. On Windows 11 they are
under **Show more options** until you trust Fontaine's certificate, as described below.

## Show "Open in Fontaine" at the top of the Windows 11 menu

The first level of the Windows 11 right-click menu only shows commands from packaged apps.
Fontaine's command comes from a small package (`fontaine-explorer.msix`) that the installer
registers. Windows installs a package only if it trusts the certificate the package is signed
with. Fontaine's certificate (`CN=Fontaine`) is self-signed, so you need to trust it once on each
machine.

If you don't trust it, nothing breaks. The installer uses the classic entries instead, under
**Show more options**.

### 1. Get the certificate

The installer puts it in the install folder:

```
%LOCALAPPDATA%\Fontaine\fontaine-explorer.cer
```

It is also in the `fontaine-windows` artifact and attached to each release.

> [!IMPORTANT]
> Check that you have the certificate from the same build as your installer. If the builds don't
> use the shared signing secret (see [Signing builds in CI](#signing-builds-in-ci)), each build
> makes its own certificate. The certificate from one build doesn't work for another build.

You can see the certificate's thumbprint before you trust it:

```powershell
(Get-PfxCertificate "$env:LOCALAPPDATA\Fontaine\fontaine-explorer.cer").Thumbprint
```

### 2. Trust it

This needs admin, one time per machine. Use one of these methods.

**Method A: PowerShell.** Open PowerShell with **Run as administrator** and run:

```powershell
Import-Certificate -FilePath "$env:LOCALAPPDATA\Fontaine\fontaine-explorer.cer" `
  -CertStoreLocation Cert:\LocalMachine\TrustedPeople
```

**Method B: Explorer.**

1. Double-click `fontaine-explorer.cer`, then choose **Install Certificate…**.
2. For **Store Location**, choose **Local Machine**.
3. Choose **Place all certificates in the following store**, then **Browse…**, then **Trusted
   People**.
4. Choose **Finish**.

Don't put the certificate in **Trusted Root Certification Authorities**. It doesn't need to be
there, and in that store it would have much more trust than it needs.

### 3. Run the installer again

The installer registers the package only during installation. After you trust the certificate,
run the same `setup.exe` again. Your settings and open files stay the same.

### 4. Check that it worked

- Right-click any file or folder. **Open in Fontaine** is now at the first level, and it isn't
  repeated under **Show more options**.
- In PowerShell, this command shows the registered package:

  ```powershell
  Get-AppxPackage Fontaine.ExplorerMenu
  ```

If the entry is still under **Show more options**, the installer couldn't register the package.
The usual cause is that you trusted the certificate from a different build. Repeat steps 1–3 with
the `.cer` from your installer's build.

### What trusting the certificate allows

The certificate goes in `LocalMachine\TrustedPeople`. That store trusts this one certificate as a
signer of packages and code. It isn't a root certificate, so it can't vouch for other
certificates. Only someone who has its private key can sign with it:

- For a local build, that is you. The key is in your `CurrentUser\My` store.
- For CI builds, that is the repository's `FONTAINE_SIGNING_PFX` secret.

### Remove the trust

Uninstalling Fontaine removes the package and every menu entry. To stop trusting the
certificate, run this in an administrator PowerShell:

```powershell
Get-ChildItem Cert:\LocalMachine\TrustedPeople | Where-Object Subject -eq 'CN=Fontaine' | Remove-Item
```

## Install on macOS

The `.dmg` contains a universal app that runs on Apple silicon and on Intel Macs, macOS 11 or
later.

1. Open the `.dmg` and drag Fontaine to **Applications**.
2. The build isn't signed with an Apple Developer ID or notarised, so Gatekeeper blocks the first
   launch. Use one of these methods to open it:
   - Right-click Fontaine in **Applications**, choose **Open**, then choose **Open** again.
   - Go to **System Settings > Privacy & Security** and choose **Open Anyway**.
   - Run `xattr -dr com.apple.quarantine /Applications/Fontaine.app`.

You only need to do this once for each version.

macOS is a secondary platform. Fontaine was designed and tested on Windows. CI builds the macOS
app, but it has had little testing. These limits are known:

- Its title bar uses Fontaine's own Windows-style controls.
- Shortcuts use Ctrl, as on Windows, not Cmd.
- The terminal opens your login shell (`$SHELL`).
- **Open With** in Finder doesn't work yet. Finder sends files to apps as Apple events, and
  Fontaine doesn't handle them yet. To open files, use **Open File…** (Ctrl+O) or Acquire.

## Build from source

You need:

- Node 24
- Rust (stable)
- On Windows:
  - the Windows 10/11 SDK, which includes `makeappx` and `signtool`
  - PowerShell 7
- On macOS: Xcode Command Line Tools

```sh
npm ci
npx tauri dev      # run with hot reload
npx tauri build    # Windows: NSIS installer; macOS: .app and .dmg
```

To run the checks:

```sh
npm run check                                 # svelte-check
npm test                                      # vitest
cargo test --manifest-path src-tauri/Cargo.toml
npm run smoke                                 # Windows: drives the built app end to end
npm run bench                                 # Windows: startup and memory budgets
```

On Windows, the build also builds and signs the Explorer menu package
(`scripts/shell/package.ps1`). The first time, it creates a self-signed `CN=Fontaine` certificate
in your `CurrentUser\My` store. To trust that certificate on your machine, run:

```sh
npm run shell:trust
```

This is the same as steps 1–2 above, and it asks for UAC. After it, run the installer again.

## Signing builds in CI

Each CI runner is a new machine. Without a shared certificate, each Windows build signs its
package with a new self-signed certificate, so you must trust each build again. To prevent this,
give the workflow one certificate:

1. On a machine that has the certificate, export it with its private key. If you already trust
   your local certificate, use that one: machines that trust it then also accept CI builds.

   ```powershell
   $cert = Get-ChildItem Cert:\CurrentUser\My -CodeSigningCert |
     Where-Object Subject -eq 'CN=Fontaine' | Sort-Object NotAfter -Descending | Select-Object -First 1
   $password = Read-Host -AsSecureString 'PFX password'
   Export-PfxCertificate -Cert $cert -FilePath fontaine-signing.pfx -Password $password
   ```

2. Add two repository secrets:

   ```powershell
   [Convert]::ToBase64String([IO.File]::ReadAllBytes("$PWD\fontaine-signing.pfx")) |
     gh secret set FONTAINE_SIGNING_PFX
   gh secret set FONTAINE_SIGNING_PFX_PASSWORD   # prompts for the password
   ```

3. Delete `fontaine-signing.pfx`.

`scripts/shell/package.ps1` imports the certificate when `FONTAINE_SIGNING_PFX` is set. It
refuses a certificate with any subject other than `CN=Fontaine`, because Windows requires the
package manifest's Publisher to match the certificate's subject.

## Project documents

- [BUILD_BRIEF.md](BUILD_BRIEF.md): what Fontaine is for, and its scope.
- [PLAN.md](PLAN.md): the milestones as built, with numbers and lessons.
- [DESIGN.md](DESIGN.md): the visual system.
- [PRODUCT.md](PRODUCT.md): the product context.
