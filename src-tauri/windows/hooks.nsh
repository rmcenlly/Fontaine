; Fontaine NSIS installer hooks (bundle.windows.nsis.installerHooks): Explorer integration.
;
; Fontaine installs per user, so every key lives under HKCU\Software\Classes and needs no admin.
;   - "Open with Fontaine" on every file             (*\shell\Fontaine)
;   - "Open folder in Fontaine" on folders           (Directory\shell\Fontaine)
;     and on a folder's empty background             (Directory\Background\shell\Fontaine)
;   - an Applications entry, so Fontaine is offered in "Open with" for text and source files
; Windows 11 shows these classic entries under "Show more options"; the top-level menu needs an
; IExplorerCommand handler and package identity, deferred (PLAN.md, Shell row).
;
; A second launch never opens a second window: the running Fontaine takes the paths
; (tauri-plugin-single-instance, src-tauri/src/launch.rs).

!define FONTAINE_EXE "$INSTDIR\${MAINBINARYNAME}.exe"
!define FONTAINE_CLASSES "Software\Classes"

!macro FontaineVerb KEY LABEL ARG
  WriteRegStr HKCU "${FONTAINE_CLASSES}\${KEY}\shell\Fontaine" "" "${LABEL}"
  WriteRegStr HKCU "${FONTAINE_CLASSES}\${KEY}\shell\Fontaine" "Icon" "$\"${FONTAINE_EXE}$\",0"
  WriteRegStr HKCU "${FONTAINE_CLASSES}\${KEY}\shell\Fontaine\command" "" "$\"${FONTAINE_EXE}$\" $\"${ARG}$\""
!macroend

!macro FontaineType EXT
  WriteRegStr HKCU "${FONTAINE_CLASSES}\Applications\${MAINBINARYNAME}.exe\SupportedTypes" "${EXT}" ""
!macroend

!macro NSIS_HOOK_POSTINSTALL
  !insertmacro FontaineVerb "*" "Open with Fontaine" "%1"
  !insertmacro FontaineVerb "Directory" "Open folder in Fontaine" "%V"
  !insertmacro FontaineVerb "Directory\Background" "Open folder in Fontaine" "%V"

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
