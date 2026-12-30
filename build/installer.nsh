; Runs after the folder page, right before installing.
; The uninstaller (also used by updates) deletes the whole install folder, so it must never be a folder
; that can hold other files. electron-builder only checks that the path contains the app's name somewhere,
; so "D:\Stremio Enhanced stuff" would be used, and later deleted, as is.
!macro customPageAfterChangeDir
  Page custom useDedicatedInstallDir

  Function useDedicatedInstallDir
    Push $0

    StrCpy $0 $INSTDIR 1 -1
    ${If} $0 == "\"
      StrCpy $INSTDIR $INSTDIR -1
    ${EndIf}

    ${GetFileName} $INSTDIR $0
    ${If} $0 == "${APP_PACKAGE_NAME}"
      ; Folder name used up to v1.4.0. Move next to it instead of nesting inside it.
      ${GetParent} $INSTDIR $INSTDIR
      StrCpy $INSTDIR "$INSTDIR\${APP_FILENAME}"
    ${ElseIf} $0 != "${APP_FILENAME}"
      StrCpy $INSTDIR "$INSTDIR\${APP_FILENAME}"
    ${EndIf}

    Pop $0
    ; Nothing to show, continue to the next page
    Abort
  FunctionEnd
!macroend
