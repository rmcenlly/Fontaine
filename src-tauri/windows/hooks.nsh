; Fontaine NSIS installer hooks (bundle.windows.nsis.installerHooks): Explorer integration.
;
; Fontaine installs per user, so every key lives under HKCU\Software\Classes and needs no admin.
;   - "Open with Fontaine" on every file             (*\shell\Fontaine)
;   - "Open folder in Fontaine" on folders           (Directory\shell\Fontaine)
;     and on a folder's empty background             (Directory\Background\shell\Fontaine)
;   - an Applications entry, so Fontaine is offered in "Open with" for text and source files
;
; Windows 11 shows classic entries only under "Show more options". Its top-level menu takes
; packaged IExplorerCommand handlers only, so on Windows 11 the installer first registers the sparse
; package fontaine-explorer.msix (src-tauri/windows/package) against the install folder; its
; handler, fontaine_shell.dll (src-tauri/shell-ext), shows "Open in Fontaine" on files, folders
; and folder backgrounds, in both menus. The classic file and folder verbs are then left out, or
; "Show more options" would list Fontaine twice. If the package is refused (its self-signed
; certificate isn't trusted on this machine: scripts/shell/trust.ps1) or this is Windows 10, the
; classic verbs are written instead.
;
; A second launch never opens a second window: the running Fontaine takes the paths
; (tauri-plugin-single-instance, src-tauri/src/launch.rs).

!define FONTAINE_EXE "$INSTDIR\${MAINBINARYNAME}.exe"
!define FONTAINE_CLASSES "Software\Classes"
!define FONTAINE_PACKAGE "Fontaine.ExplorerMenu"

; Runs a PowerShell snippet with $env:FONTAINE_DIR set to the install folder (paths never pass
; through quoting). 64-bit PowerShell: the Appx cmdlets don't load in the 32-bit one. Exit code
; left on the stack.
!macro FontainePowerShell SCRIPT
  System::Call 'Kernel32::SetEnvironmentVariable(t "FONTAINE_DIR", t "$INSTDIR")'
  StrCpy $R9 "$WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe"
  ${If} ${FileExists} "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
    StrCpy $R9 "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
  ${EndIf}
  nsExec::ExecToLog `"$R9" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "try { ${SCRIPT}; exit 0 } catch { Write-Output $$_.Exception.Message; exit 1 }"`
!macroend

; Explorer's COM surrogate keeps fontaine_shell.dll loaded. Stop the surrogates holding it, then
; move it aside (renaming a loaded DLL is allowed) so the file can be replaced or removed.
!macro FontaineReleaseShellDll
  !insertmacro FontainePowerShell "$$f = Join-Path $$env:FONTAINE_DIR 'fontaine_shell.dll'; Get-Process dllhost -ErrorAction SilentlyContinue | Where-Object { try { $$_.Modules.FileName -contains $$f } catch { $$false } } | Stop-Process -Force -ErrorAction SilentlyContinue"
  Pop $R8
  ${If} ${FileExists} "$INSTDIR\fontaine_shell.dll"
    Delete "$INSTDIR\fontaine_shell.dll.old"
    Rename "$INSTDIR\fontaine_shell.dll" "$INSTDIR\fontaine_shell.dll.old"
    Delete /REBOOTOK "$INSTDIR\fontaine_shell.dll.old"
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro FontaineReleaseShellDll
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
    !insertmacro FontainePowerShell "Get-AppxPackage -Name ${FONTAINE_PACKAGE} | Remove-AppxPackage -ErrorAction Stop"
    Pop $R8
  ${EndIf}
  !insertmacro FontaineReleaseShellDll
!macroend

!macro FontaineVerb KEY LABEL ARG
  WriteRegStr HKCU "${FONTAINE_CLASSES}\${KEY}\shell\Fontaine" "" "${LABEL}"
  WriteRegStr HKCU "${FONTAINE_CLASSES}\${KEY}\shell\Fontaine" "Icon" "$\"${FONTAINE_EXE}$\",0"
  WriteRegStr HKCU "${FONTAINE_CLASSES}\${KEY}\shell\Fontaine\command" "" "$\"${FONTAINE_EXE}$\" $\"${ARG}$\""
!macroend

!macro FontaineType EXT
  WriteRegStr HKCU "${FONTAINE_CLASSES}\Applications\${MAINBINARYNAME}.exe\SupportedTypes" "${EXT}" ""
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; Windows 11 is build 22000 and later.
  StrCpy $R7 1
  ReadRegStr $R6 HKLM "SOFTWARE\Microsoft\Windows NT\CurrentVersion" "CurrentBuildNumber"
  ${If} $R6 >= 22000
    !insertmacro FontainePowerShell "Add-AppxPackage -Path (Join-Path $$env:FONTAINE_DIR 'fontaine-explorer.msix') -ExternalLocation $$env:FONTAINE_DIR -ForceUpdateFromAnyVersion -ErrorAction Stop"
    Pop $R7
  ${EndIf}
  ${If} $R7 == 0
    DeleteRegKey HKCU "${FONTAINE_CLASSES}\*\shell\Fontaine"
    DeleteRegKey HKCU "${FONTAINE_CLASSES}\Directory\shell\Fontaine"
    DeleteRegKey HKCU "${FONTAINE_CLASSES}\Directory\Background\shell\Fontaine"
  ${Else}
    !insertmacro FontaineVerb "*" "Open with Fontaine" "%1"
    !insertmacro FontaineVerb "Directory" "Open folder in Fontaine" "%V"
    !insertmacro FontaineVerb "Directory\Background" "Open folder in Fontaine" "%V"
  ${EndIf}

  WriteRegStr HKCU "${FONTAINE_CLASSES}\Applications\${MAINBINARYNAME}.exe" "FriendlyAppName" "Fontaine"
  WriteRegStr HKCU "${FONTAINE_CLASSES}\Applications\${MAINBINARYNAME}.exe\DefaultIcon" "" "$\"${FONTAINE_EXE}$\",0"
  WriteRegStr HKCU "${FONTAINE_CLASSES}\Applications\${MAINBINARYNAME}.exe\shell\open\command" "" "$\"${FONTAINE_EXE}$\" $\"%1$\""
  ; Offered in "Open with" for these; "Open with Fontaine" above still works on any file.
  !insertmacro FontaineType ".txt"
  !insertmacro FontaineType ".log"
  !insertmacro FontaineType ".md"
  !insertmacro FontaineType ".markdown"
  !insertmacro FontaineType ".json"
  !insertmacro FontaineType ".jsonc"
  !insertmacro FontaineType ".yml"
  !insertmacro FontaineType ".yaml"
  !insertmacro FontaineType ".toml"
  !insertmacro FontaineType ".ini"
  !insertmacro FontaineType ".cfg"
  !insertmacro FontaineType ".conf"
  !insertmacro FontaineType ".xml"
  !insertmacro FontaineType ".csv"
  !insertmacro FontaineType ".html"
  !insertmacro FontaineType ".css"
  !insertmacro FontaineType ".js"
  !insertmacro FontaineType ".ts"
  !insertmacro FontaineType ".tsx"
  !insertmacro FontaineType ".jsx"
  !insertmacro FontaineType ".svelte"
  !insertmacro FontaineType ".rs"
  !insertmacro FontaineType ".py"
  !insertmacro FontaineType ".cs"
  !insertmacro FontaineType ".go"
  !insertmacro FontaineType ".java"
  !insertmacro FontaineType ".c"
  !insertmacro FontaineType ".cpp"
  !insertmacro FontaineType ".h"
  !insertmacro FontaineType ".sql"
  !insertmacro FontaineType ".sh"
  !insertmacro FontaineType ".ps1"
  !insertmacro FontaineType ".bat"
  !insertmacro FontaineType ".cmd"

  ; Tell Explorer the associations changed, so the menu updates without a sign-out.
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; An update runs the old uninstaller first (/UPDATE); keep the entries, as Tauri keeps shortcuts.
  ${If} $UpdateMode <> 1
    DeleteRegKey HKCU "${FONTAINE_CLASSES}\*\shell\Fontaine"
    DeleteRegKey HKCU "${FONTAINE_CLASSES}\Directory\shell\Fontaine"
    DeleteRegKey HKCU "${FONTAINE_CLASSES}\Directory\Background\shell\Fontaine"
    DeleteRegKey HKCU "${FONTAINE_CLASSES}\Applications\${MAINBINARYNAME}.exe"
    System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
  ${EndIf}
!macroend
