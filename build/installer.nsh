; The name of the folder the app is installed in. electron-builder would use "Stremio Enhanced" here, but
; Stremio Enhanced NG already installs into a folder with that name, and uninstalling or updating this app
; deletes its whole folder. This is also the name used up to v1.4.1, so existing installs stay where they are.
!undef APP_FILENAME
!define APP_FILENAME "${APP_PACKAGE_NAME}"

; Runs after the folder page, right before installing.
; The uninstaller (also used by updates) deletes the whole install folder, so it must never be a folder
; that can hold other files. electron-builder only checks that the path contains the app's name somewhere,
; so "D:\stremio-enhanced stuff" would be used, and later deleted, as is.
!macro customPageAfterChangeDir
  Page custom useDedicatedInstallDir

  Function useDedicatedInstallDir
    Push $0

    StrCpy $0 $INSTDIR 1 -1
    ${If} $0 == "\"
      StrCpy $INSTDIR $INSTDIR -1
    ${EndIf}

    ${GetFileName} $INSTDIR $0
    ${If} $0 != "${APP_FILENAME}"
      StrCpy $INSTDIR "$INSTDIR\${APP_FILENAME}"
    ${EndIf}

    Pop $0
    ; Nothing to show, continue to the next page
    Abort
  FunctionEnd
!macroend
