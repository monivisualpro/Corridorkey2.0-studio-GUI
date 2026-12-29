; SPDX-License-Identifier: MIT
; Copyright (c) 2026 Moni Visual Pro
;
; Inno Setup 6.3+ script for Corridorkey2.0 studio-GUI.
; Build:  npm run installer:win        (packs the Electron app, then calls ISCC)
;    or:  ISCC /DAppVersion=2.1.0 installer\CorridorKeyStudio.iss

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#define AppName      "Corridorkey2.0 studio-GUI"
#define AppExe       "Corridorkey2.0 studio-GUI.exe"
#define AppPublisher "Moni Visual Pro"
#define SourceDir    "..\dist_electron\win-unpacked"

[Setup]
; Never change this GUID: it is how Windows recognises upgrades of the same app.
AppId={{6F1B7C42-5D0A-4E7E-9B35-2C8A1D4E7F90}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
AppPublisher={#AppPublisher}
DefaultDirName={autopf}\{#AppName}
DefaultGroupName={#AppName}
DisableProgramGroupPage=yes
; Per-user by default (no admin prompt). The user can still choose "all users" in the wizard.
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=..\dist_electron\installer
OutputBaseFilename=Corridorkey2.0-studio-GUI-{#AppVersion}-win-inno-setup
SetupIconFile=..\build\icon.ico
UninstallDisplayIcon={app}\{#AppExe}
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
; Shows the MIT licence of the GUI AND the Corridor Key licence of the engine, both must be accepted.
LicenseFile=LICENSES_COMBINED.txt
VersionInfoVersion={#AppVersion}
VersionInfoCompany={#AppPublisher}
VersionInfoDescription={#AppName} installer
CloseApplications=yes
RestartApplications=no

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked
Name: "prereqs"; Description: "Install missing tools: Python, Git and FFmpeg (uses winget, needs internet)"; GroupDescription: "Required tools"

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\install.bat"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\LICENSE"; DestDir: "{app}\licenses"; Flags: ignoreversion
Source: "..\NOTICE.md"; DestDir: "{app}\licenses"; Flags: ignoreversion
Source: "..\THIRD_PARTY_LICENSES.md"; DestDir: "{app}\licenses"; Flags: ignoreversion
Source: "..\engine\CorridorKey2.0\LICENSE"; DestDir: "{app}\licenses"; DestName: "CorridorKey-engine-LICENSE.txt"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\{#AppName}"; Filename: "{app}\{#AppExe}"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\{#AppExe}"; Tasks: desktopicon

[Run]
Filename: "{cmd}"; Parameters: "/c """"{app}\install.bat"" /prereq /quiet"""; StatusMsg: "Checking Python, Git and FFmpeg (a console window shows the progress)..."; Flags: waituntilterminated; Tasks: prereqs
Filename: "{app}\{#AppExe}"; Description: "{cm:LaunchProgram,{#AppName}}"; Flags: nowait postinstall skipifsilent

[Code]
{ Models, the Python environment, settings and job history live in %APPDATA%\CorridorKey2Studio.
  Rendered files are written to Documents\CorridorKey Studio Renders and are never touched here. }
procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  DataDir: String;
begin
  if CurUninstallStep = usPostUninstall then
  begin
    DataDir := ExpandConstant('{userappdata}\CorridorKey2Studio');
    if (not UninstallSilent) and DirExists(DataDir) then
    begin
      if MsgBox('Also delete the downloaded models (several GB), the Python environment, settings and job history?' + #13#10#13#10 +
                DataDir + #13#10#13#10 +
                'Your rendered files in Documents are kept either way. Choose No to keep everything for a later reinstall.',
                mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES then
        DelTree(DataDir, True, True, True);
    end;
  end;
end;
