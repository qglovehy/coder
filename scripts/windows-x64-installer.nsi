Unicode true
Target amd64-unicode
!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"
!include "WinMessages.nsh"
Name "${PRODUCT_NAME} (x64)"
OutFile "..\..\Output\${INSTALL_OUTPUT_NAME}"
InstallDir "1"
RequestExecutionLevel user
ManifestDPIAware true
SetCompressor zlib
ShowInstDetails show
ShowUninstDetails show
!define MUI_ICON "${CODER_ICON}"
!define MUI_UNICON "${CODER_ICON}"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_FUNCTION OpenCodeR
!define MUI_FINISHPAGE_RUN_TEXT "打开 CodeR"
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
UninstPage custom un.Options un.SaveOptions
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_UNPAGE_FINISH
!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "English"
!include "nsDialogs.nsh"

Var KeepConfiguration
Var KeepCheckbox
Var WorkerResult
Var WorkerCommand
Var ProgressControl
Var InstallerPid

Function .onInit
    SetShellVarContext current
    ; Share the existing registration view so x86 and x64 replace one installation.
    SetRegView 32
    ${GetParameters} $0
    ${If} $INSTDIR != "1"
        Return
    ${EndIf}
    ReadRegStr $0 HKCU "Software\${PRODUCT_PATHNAME}" "InstallLocation"
    ${If} $0 != ""
        StrCpy $INSTDIR $0
    ${Else}
        StrCpy $INSTDIR "$LOCALAPPDATA\Programs\${INSTALL_APPEND_PATH}"
        ${GetDrives} "HDD" SelectDefaultDrive
    ${EndIf}
FunctionEnd

Function SelectDefaultDrive
    StrCmp $9 "C:\" next_drive
    ${DriveSpace} "$9" "/D=F /S=M" $0
    IntCmp $0 500 0 next_drive 0
    ClearErrors
    GetTempFileName $1 "$9"
    ${IfNot} ${Errors}
        Delete "$1"
        StrCpy $INSTDIR "$9${INSTALL_APPEND_PATH}"
        Push "StopGetDrives"
        Return
    ${EndIf}
next_drive:
    ClearErrors
    Push ""
FunctionEnd

Function OpenCodeR
    ExecShell "open" "$INSTDIR\Start-CodeR.vbs" "--open"
FunctionEnd

Function ExtractCallback
    Pop $0
    Pop $1
    IntOp $0 $0 * 35
    IntOp $0 $0 / $1
    GetDlgItem $ProgressControl $HWNDPARENT 1004
    SendMessage $ProgressControl ${PBM_SETPOS} $0 0
FunctionEnd

!macro RunDirectWorker
    ClearErrors
    ExecWait $WorkerCommand $WorkerResult
    ${If} ${Errors}
        StrCpy $WorkerResult "error"
    ${EndIf}
!macroend

!macro RunWorker Action WorkerArguments
    Delete "$PLUGINSDIR\coder-error.txt"
    DetailPrint "CodeR: ${Action}"
    StrCpy $WorkerCommand '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "$PLUGINSDIR\coder-native.ps1" -Action ${Action} -Workspace "$INSTDIR" -KeepConfig $KeepConfiguration -ResultFile "$PLUGINSDIR\coder-error.txt" ${WorkerArguments}'
    !if "${Action}" == "Prepare"
        ; Preparation only validates the target and closes the old installation.
        !insertmacro RunDirectWorker
    !else
        Delete "$PLUGINSDIR\coder-worker-started.txt"
        nsExec::ExecToLog '$WorkerCommand -UnicodeLog -StartedFile "$PLUGINSDIR\coder-worker-started.txt"'
        Pop $WorkerResult
        ; Either PowerShell failed before the relay entered, or the relay confirmed the worker never entered.
        ${If} $WorkerResult == "-1073741801"
        ${AndIfNot} ${FileExists} "$PLUGINSDIR\coder-worker-started.txt"
            DetailPrint "CodeR: ${Action}, the log relay exited before startup (exit: $WorkerResult)."
            StrCpy $WorkerResult "2"
        ${EndIf}
        ${If} $WorkerResult == "2"
        ${OrIf} $WorkerResult == "error"
            DetailPrint "CodeR: ${Action}, retrying without the log relay (exit: $WorkerResult)."
            !insertmacro RunDirectWorker
        ${EndIf}
    !endif
    ${If} $WorkerResult != "0"
        StrCpy $0 "CodeR ${Action} failed (exit: $WorkerResult)."
        ClearErrors
        FileOpen $1 "$PLUGINSDIR\coder-error.txt" r
        ${IfNot} ${Errors}
            FileReadUTF16LE $1 $0
            FileClose $1
        ${EndIf}
        DetailPrint "$0"
        SetErrorLevel 1
        IfSilent +2
        MessageBox MB_OK|MB_ICONSTOP "$0"
        Abort
    ${EndIf}
!macroend

Section "CodeR" SEC_MAIN
    InitPluginsDir
    SetOutPath "$PLUGINSDIR"
    File /oname=coder-native.ps1 "..\..\tools\windows-native-installer.ps1"
    StrCpy $KeepConfiguration "1"
        ; Keep this handle until the wizard exits, including while files are extracted.
        System::Call 'kernel32::CreateMutexW(p 0, i 0, w "Global\${PRODUCT_PATHNAME}-Installer") p.r0 ?e'
        Pop $1
        ${If} $0 == 0
        ${OrIf} $1 == 183
            SetErrorLevel 1
            Abort "另一个 CodeR 安装程序正在运行，请关闭后重试。"
        ${EndIf}
        System::Call 'kernel32::GetCurrentProcessId() i.s'
        Pop $InstallerPid
        !insertmacro RunWorker Prepare '-InstallerPid $InstallerPid'
    SetOutPath "$INSTDIR"
    !include "..\app.nsh"
    ${If} ${Errors}
        SetErrorLevel 1
        Abort "释放文件失败，请检查可用空间和目录权限。"
    ${EndIf}
    !insertmacro RunWorker Install '-InstallerPid $InstallerPid'
    ClearErrors
    WriteUninstaller "$INSTDIR\Uninstall-CodeR.exe"
    CreateShortCut "$DESKTOP\${PRODUCT_NAME}.lnk" "$INSTDIR\Start-CodeR.vbs" "--open" "$INSTDIR\scripts\assets\coder-logo.ico"
    CreateDirectory "$SMPROGRAMS\${PRODUCT_NAME}"
    CreateShortCut "$SMPROGRAMS\${PRODUCT_NAME}\${PRODUCT_NAME}.lnk" "$INSTDIR\Start-CodeR.vbs" "--open" "$INSTDIR\scripts\assets\coder-logo.ico"
    WriteRegStr HKCU "Software\${PRODUCT_PATHNAME}" "InstallLocation" "$INSTDIR"
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${PRODUCT_PATHNAME}" "DisplayName" "${PRODUCT_NAME} (x64)"
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${PRODUCT_PATHNAME}" "DisplayVersion" "${PRODUCT_VERSION}"
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${PRODUCT_PATHNAME}" "Publisher" "${PRODUCT_PUBLISHER}"
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${PRODUCT_PATHNAME}" "DisplayIcon" "$INSTDIR\scripts\assets\coder-logo.ico"
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${PRODUCT_PATHNAME}" "UninstallString" '"$INSTDIR\Uninstall-CodeR.exe"'
    ${If} ${Errors}
        SetErrorLevel 1
        Abort "无法创建卸载入口或快捷方式，请检查目录权限后重试。"
    ${EndIf}
    SetErrorLevel 0
SectionEnd

Function un.onInit
    SetShellVarContext current
    SetRegView 32
    StrCpy $KeepConfiguration "1"
FunctionEnd

Function un.Options
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == "error"
        Abort
    ${EndIf}
    ${NSD_CreateCheckbox} 0 8u 100% 16u "保留账号、配置和聊天记录"
    Pop $KeepCheckbox
    ${If} $KeepCheckbox == "error"
        Abort
    ${EndIf}
    ${NSD_Check} $KeepCheckbox
    nsDialogs::Show
FunctionEnd

Function un.SaveOptions
    ${NSD_GetState} $KeepCheckbox $KeepConfiguration
FunctionEnd

Section "Uninstall"
    InitPluginsDir
    SetOutPath "$PLUGINSDIR"
    File /oname=coder-native.ps1 "..\..\tools\windows-native-installer.ps1"
    !insertmacro RunWorker Uninstall ''
    ReadRegStr $0 HKCU "Software\${PRODUCT_PATHNAME}" "InstallLocation"
    ${If} $0 == "$INSTDIR"
    ${OrIf} $0 == ""
        Delete "$DESKTOP\${PRODUCT_NAME}.lnk"
        Delete "$SMPROGRAMS\${PRODUCT_NAME}\${PRODUCT_NAME}.lnk"
        RMDir "$SMPROGRAMS\${PRODUCT_NAME}"
        DeleteRegKey HKCU "Software\${PRODUCT_PATHNAME}"
        DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${PRODUCT_PATHNAME}"
    ${EndIf}
    SetErrorLevel 0
SectionEnd
