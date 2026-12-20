Unicode true
!include "FileFunc.nsh"
RequestExecutionLevel user
Name "QuotaWing"
OutFile "${OUTPUT}"
InstallDir "$LOCALAPPDATA\Programs\QuotaWing"
Icon "${ICON}"
UninstallIcon "${ICON}"
SetCompressor zlib
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "QuotaWing"
VIAddVersionKey "FileDescription" "QuotaWing Setup"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "CompanyName" "Applyron"
VIAddVersionKey "LegalCopyright" "Copyright (c) 2026 Applyron and QuotaWing contributors"
!define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\QuotaWing"

Page instfiles
UninstPage uninstConfirm
UninstPage instfiles

Section "Install"
  SetShellVarContext current
  SetOutPath "$INSTDIR"
  File /r "${SOURCE}\*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\QuotaWing.lnk" "$INSTDIR\quotawing.exe"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayName" "QuotaWing"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "Publisher" "Applyron"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayIcon" "$INSTDIR\quotawing.exe"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoRepair" 1
  ${GetParameters} $0
  ${GetOptions} $0 "/QUOTAWINGUPDATE" $1
  IfErrors +2
  Exec '"$INSTDIR\quotawing.exe"'
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  StrCmp "$INSTDIR" "$LOCALAPPDATA\Programs\QuotaWing" +2
  Abort
  !include "${MANIFEST}"
  Delete "$SMPROGRAMS\QuotaWing.lnk"
  DeleteRegKey HKCU "${UNINSTALL_KEY}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
