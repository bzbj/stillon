#ifndef AppVersion
  #error AppVersion is required
#endif
#ifndef AppArch
  #error AppArch is required
#endif
#ifndef PayloadDir
  #error PayloadDir is required
#endif
#ifndef OutputDir
  #error OutputDir is required
#endif
#ifndef UnsignedSuffix
  #define UnsignedSuffix "-unsigned"
#endif

[Setup]
AppId={{85A34765-6311-41BB-A86D-5AB8FB4FA0A1}
AppName=StillOn
AppVersion={#AppVersion}
AppVerName=StillOn 0.8.8 Preview 6
AppPublisher=StillOn
AppPublisherURL=https://github.com/bzbj/stillon
DefaultDirName={localappdata}\Programs\StillOn
DefaultGroupName=StillOn
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
#if AppArch == "arm64"
ArchitecturesAllowed=arm64
ArchitecturesInstallIn64BitMode=arm64
MinVersion=10.0.22000
#else
ArchitecturesAllowed=x64compatible and not arm64
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
#endif
OutputDir={#OutputDir}
OutputBaseFilename=StillOn-{#AppVersion}-windows-{#AppArch}{#UnsignedSuffix}-setup
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
DisableWelcomePage=no
DisableReadyPage=yes
DisableFinishedPage=yes
DisableDirPage=yes
WizardImageFile=Side.png
WizardSmallImageFile=Mark.png
WizardImageStretch=yes
ExtraDiskSpaceRequired={#RuntimeSpace}
SetupIconFile=StillOn.ico
UninstallDisplayIcon={app}\StillOn.exe
CloseApplications=no
RestartApplications=no
SetupLogging=yes
#ifdef SignedRelease
SignTool=stillon
SignedUninstaller=yes
#endif

[Files]
Source: "{#PayloadDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[InstallDelete]
Type: filesandordirs; Name: "{app}\payload"

[Icons]
Name: "{group}\StillOn"; Filename: "{app}\StillOn.exe"

[Messages]
WelcomeLabel1=Install [name/ver]
WelcomeLabel2=Use your computer from a browser. StillOn runs in the background and starts when you sign in.%n%nAllow about {#SetupMB} MB for local setup, plus space for a backup of existing data. The desktop package includes the local runtime.%n%nAfter launch, set up Codex or connect Claude Code in your browser. Hold Shift when launching to review permissions.
ButtonNext=&Install

[UninstallDelete]
Type: files; Name: "{app}\runtime.id"

[Run]
Filename: "{app}\StillOn.exe"; Parameters: "--stage"; Flags: runasoriginaluser waituntilterminated
Filename: "{app}\StillOn.exe"; Flags: nowait skipifsilent runasoriginaluser

[Code]
// Only reuse this exact per-user build. The launcher verifies the full runtime,
// checks ownership and handles a stopped service. Never elevate a user copy.
function InitializeSetup(): Boolean;
var
  Base, Launcher, Manifest: String;
  ResultCode: Integer;
begin
  Result := True;
  if WizardSilent or IsAdmin then Exit;
  Base := ExpandConstant('{localappdata}\Programs\StillOn');
  Launcher := Base + '\StillOn.exe';
  Manifest := Base + '\payload\stillon-bundle.json';
  if not FileExists(ExpandConstant('{localappdata}\StillOn\ManagedUpdates\desktop.json')) then Exit;
  if not FileExists(Base + '\StillOn.exe.config') then Exit;
  if CompareText(GetSHA256OfFile(Base + '\StillOn.exe.config'), '{#ConfigHash}') <> 0 then Exit;
  if not FileExists(Launcher) or not FileExists(Manifest) then Exit;
  if CompareText(GetSHA256OfFile(Launcher), '{#LauncherHash}') <> 0 then Exit;
  if CompareText(GetSHA256OfFile(Manifest), '{#BundleHash}') <> 0 then Exit;
  if Exec(Launcher, '', Base, SW_SHOWNORMAL, ewWaitUntilTerminated, ResultCode) then
    if ResultCode = 0 then Result := False;
end;

function InitializeUninstall(): Boolean;
var
  ResultCode: Integer;
begin
  Result := Exec(ExpandConstant('{app}\StillOn.exe'), '--remove-services', '', SW_HIDE, ewWaitUntilTerminated, ResultCode) and (ResultCode = 0);
  if not Result then
    MsgBox('StillOn could not stop safely. Finish active tasks or update recovery, then retry uninstalling. Your data has been kept.', mbError, MB_OK);
end;
