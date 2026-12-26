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
Source: "{#PayloadDir}\StillOn.exe"; DestName: "Storage.exe"; Flags: dontcopy
Source: "{#PayloadDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[InstallDelete]
Type: filesandordirs; Name: "{app}\payload"

[Icons]
Name: "{group}\StillOn"; Filename: "{app}\StillOn.exe"

[Messages]
WelcomeLabel1=Install [name/ver]
WelcomeLabel2=StillOn runs in the background. Launch it to connect Codex or Claude Code.%n%nWorkspace files and provider data stay in their own folders.
ButtonNext=&Install

[UninstallDelete]
Type: files; Name: "{app}\runtime.id"

[Run]
Filename: "{app}\StillOn.exe"; Parameters: "--stage"; Flags: runasoriginaluser waituntilterminated
Filename: "{app}\StillOn.exe"; Flags: nowait skipifsilent runasoriginaluser

[Code]
var
  SelectedRoot, DefaultFolder, DefaultLetter: String;
  Existing, Locked, HelperReady: Boolean;

function PrepareDrive(Letter: String): Boolean;
var
  Code: Integer;
  Choice: AnsiString;
begin
  Result := False;
  if not HelperReady then begin
    ExtractTemporaryFile('Storage.exe');
    HelperReady := True;
  end;
  if not Exec(ExpandConstant('{tmp}\Storage.exe'), '--prepare-storage ' + Letter,
    ExpandConstant('{tmp}'), SW_HIDE, ewWaitUntilTerminated, Code) then Exit;
  if Code <> 0 then Exit;
  if not LoadStringFromFile(ExpandConstant('{tmp}\storage-choice.txt'), Choice) then Exit;
  SelectedRoot := String(Choice);
  WizardForm.DirEdit.Text := SelectedRoot + '\App';
  Result := True;
end;

// Check the bridge with the embedded, read-only helper. Inno has not
// touched the installed program directory at this point.
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Code: Integer;
begin
  Result := '';
  if not Existing and not FileExists(GetEnv('LOCALAPPDATA') + '\StillOn\ManagedUpdates\desktop.json') then Exit;
  if not HelperReady then begin
    ExtractTemporaryFile('Storage.exe');
    HelperReady := True;
  end;
  if not Exec(ExpandConstant('{tmp}\Storage.exe'), '--check-upgrade {#AppVersion}',
      ExpandConstant('{tmp}'), SW_HIDE, ewWaitUntilTerminated, Code) then begin
    Result := 'StillOn could not check the installation. Check access to your installation drive and try again.';
    Exit;
  end;
  if Code = 3 then
    Result := 'Install and open StillOn 0.8.11 Preview 3 (0.8.10.3) once before upgrading to {#AppVersion}.' + #13#10 +
      'https://stillon.cc/setup/preview-3/' + #13#10 + 'Your installed version has been kept.'
  else if Code <> 0 then
    Result := 'StillOn could not check your original storage. Reconnect the drive and retry.';
end;

procedure InitializeWizard();
var
  Home, Requested: String;
begin
  Home := GetEnv('USERPROFILE');
  DefaultFolder := WizardForm.DirEdit.Text;
  DefaultLetter := Uppercase(Copy(ExpandConstant('{localappdata}'), 1, 1));
  Existing := FileExists(Home + '\.stillon-location');
  Locked := Existing or DirExists(Home + '\.stillon') or DirExists(Home + '\.kanna') or
    DirExists(GetEnv('LOCALAPPDATA') + '\StillOn\ManagedUpdates') or
    FileExists(DefaultFolder + '\StillOn.exe') or
    FileExists(ExpandConstant('{localappdata}\Programs\StillOn\StillOn.exe'));
  Requested := Uppercase(ExpandConstant('{param:STILLONDRIVE|}'));
  if Existing then begin
    if not PrepareDrive('existing') then
      RaiseException('StillOn storage is unavailable. Reconnect your original drive and retry.');
  end;
  if Locked then begin
    if Requested <> '' then RaiseException('Keep the current drive to preserve your conversations.');
    WizardForm.WelcomeLabel2.Caption := 'StillOn will keep your existing storage location and conversations.' + #13#10#13#10 +
      'Allow about {#SetupMB} MB for setup. Compatible upgrades keep data in place. Migrations may need extra space.' + #13#10#13#10 +
      'Keep your computer on until the update finishes.';
    Exit;
  end;
  if Requested <> '' then begin
    if (Length(Requested) <> 1) or (Pos(Requested, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') = 0) then
      RaiseException('Invalid StillOn drive.');
    if not PrepareDrive(Requested) then RaiseException('Cannot prepare the selected StillOn drive.');
    Exit;
  end;
  WizardForm.WelcomeLabel2.Caption := 'StillOn will use your Windows user folder.' + #13#10#13#10 +
    'Allow about {#SetupMB} MB for setup, plus room for conversations and updates.';
end;

function NextButtonClick(CurPageID: Integer): Boolean;
var
  Free, Total: Int64;
begin
  Result := True;
  if (CurPageID <> wpWelcome) or Locked or (SelectedRoot <> '') then Exit;
  Result := GetSpaceOnDisk64(DefaultLetter + ':\', Free, Total) and (Free div 1048576 >= {#SetupMB});
  if not Result then MsgBox('Check available space on the installation drive and try again.', mbError, MB_OK);
end;

// Only reuse this exact per-user build. The launcher verifies the full runtime,
// checks ownership and handles a stopped service. Never elevate a user copy.
function InitializeSetup(): Boolean;
var
  Base, Launcher: String;
  ResultCode: Integer;
begin
  Result := True;
  if WizardSilent or IsAdmin or FileExists(GetEnv('USERPROFILE') + '\.stillon-location') then Exit;
  Base := ExpandConstant('{localappdata}\Programs\StillOn');
  Launcher := Base + '\StillOn.exe';
  if not FileExists(ExpandConstant('{localappdata}\StillOn\ManagedUpdates\desktop.json')) then Exit;
  if not FileExists(Base + '\StillOn.exe.config') then Exit;
  if CompareText(GetSHA256OfFile(Base + '\StillOn.exe.config'), '{#ConfigHash}') <> 0 then Exit;
  if not FileExists(Launcher) then Exit;
  if CompareText(GetSHA256OfFile(Launcher), '{#LauncherHash}') <> 0 then Exit;
  // Only the hash-checked launcher resolves payload or runtime.id. An ordinary
  // service or permission failure must not silently start another installation.
  if Exec(Launcher, '--resume-build {#BundleHash} {#BunHash} {#EntryHash}', Base, SW_SHOWNORMAL, ewWaitUntilTerminated, ResultCode) then
    if ResultCode <> 2 then Result := False;
end;

function InitializeUninstall(): Boolean;
var
  ResultCode: Integer;
begin
  Result := Exec(ExpandConstant('{app}\StillOn.exe'), '--remove-services', '', SW_HIDE, ewWaitUntilTerminated, ResultCode) and (ResultCode = 0);
  if not Result then
    MsgBox('StillOn could not stop safely. Finish active tasks or update recovery, then retry uninstalling. Your data has been kept.', mbError, MB_OK);
end;
