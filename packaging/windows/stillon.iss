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
AppVerName=StillOn 0.8.8 Preview 7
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
  Drives: TNewComboBox;
  StorageHint: TNewStaticText;
  Letters, SelectedRoot, DefaultFolder, DefaultLetter: String;
  Existing, Locked, HelperReady: Boolean;

function DriveType(Path: String): Integer;
  external 'GetDriveTypeW@kernel32.dll stdcall';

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

procedure RefreshStorage(Sender: TObject);
var
  Letter: String;
  Free, Total: Int64;
begin
  Letter := Copy(Letters, Drives.ItemIndex + 1, 1);
  WizardForm.NextButton.Enabled := GetSpaceOnDisk64(Letter + ':\', Free, Total);
  if not WizardForm.NextButton.Enabled then begin
    StorageHint.Caption := 'Drive unavailable. Choose another drive.';
    Exit;
  end;
  StorageHint.Caption := IntToStr({#SetupMB}) + ' MB for setup   /   ' +
    IntToStr(Free div 1048576) + ' MB available' + #13#10 +
    'Conversation history and updates will use more space over time.';
  if Free div 1048576 < {#SetupMB} then begin
    WizardForm.NextButton.Enabled := False;
    StorageHint.Caption := 'Not enough space. Setup needs ' + IntToStr({#SetupMB}) +
      ' MB. This drive has ' + IntToStr(Free div 1048576) + ' MB available.';
  end;
end;

procedure InitializeWizard();
var
  I: Integer;
  Letter, Home, Requested: String;
  LabelDrive: TNewStaticText;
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
    WizardForm.WelcomeLabel2.Caption := 'StillOn will keep your existing storage location and conversations.' +
      #13#10#13#10 + 'Allow about {#SetupMB} MB for setup, plus room for backups and future conversations.' +
      #13#10#13#10 + 'Keep your computer on until the update finishes.';
    Exit;
  end;
  if Requested <> '' then begin
    if (Length(Requested) <> 1) or (Pos(Requested, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') = 0) then
      RaiseException('Invalid StillOn drive.');
    if not PrepareDrive(Requested) then RaiseException('Cannot prepare the selected StillOn drive.');
    Exit;
  end;
  if WizardSilent then Exit;
  Letters := DefaultLetter;
  Drives := TNewComboBox.Create(WizardForm);
  Drives.Parent := WizardForm.WelcomePage;
  Drives.Style := csDropDownList;
  Drives.Items.Add(DefaultLetter + ':   (default)');
  for I := 1 to 26 do begin
    Letter := Copy('ABCDEFGHIJKLMNOPQRSTUVWXYZ', I, 1);
    if (Letter <> DefaultLetter) and (DriveType(Letter + ':\') = 3) then begin
      Letters := Letters + Letter;
      Drives.Items.Add(Letter + ':');
    end;
  end;
  LabelDrive := TNewStaticText.Create(WizardForm);
  LabelDrive.Parent := WizardForm.WelcomePage;
  LabelDrive.Caption := 'StillOn app, conversations and updates';
  LabelDrive.Left := WizardForm.WelcomeLabel2.Left;
  LabelDrive.Top := WizardForm.WelcomeLabel2.Top + ScaleY(70);
  WizardForm.WelcomeLabel2.Height := ScaleY(66);
  Drives.Left := LabelDrive.Left;
  Drives.Top := LabelDrive.Top + LabelDrive.Height + ScaleY(6);
  Drives.Width := WizardForm.WelcomeLabel2.Width;
  Drives.ItemIndex := 0;
  StorageHint := TNewStaticText.Create(WizardForm);
  StorageHint.Parent := WizardForm.WelcomePage;
  StorageHint.AutoSize := False;
  StorageHint.WordWrap := True;
  StorageHint.Left := LabelDrive.Left;
  StorageHint.Top := Drives.Top + Drives.Height + ScaleY(9);
  StorageHint.Width := Drives.Width;
  StorageHint.Height := WizardForm.WelcomePage.ClientHeight - StorageHint.Top - ScaleY(4);
  Drives.OnChange := @RefreshStorage;
  RefreshStorage(nil);
end;

procedure CurPageChanged(CurPageID: Integer);
begin
  if (CurPageID = wpWelcome) and (Drives <> nil) then RefreshStorage(nil);
end;

function NextButtonClick(CurPageID: Integer): Boolean;
var
  Letter: String;
begin
  Result := True;
  if (CurPageID <> wpWelcome) or (Drives = nil) then Exit;
  RefreshStorage(nil);
  Result := WizardForm.NextButton.Enabled;
  if not Result then Exit;
  Letter := Copy(Letters, Drives.ItemIndex + 1, 1);
  if Letter = DefaultLetter then WizardForm.DirEdit.Text := DefaultFolder
  else if Copy(SelectedRoot, 1, 1) <> Letter then begin
    Result := PrepareDrive(Letter);
    if not Result then MsgBox('Cannot create a private folder here. Choose a writable local NTFS drive.', mbError, MB_OK);
  end;
end;

// Only reuse this exact per-user build. The launcher verifies the full runtime,
// checks ownership and handles a stopped service. Never elevate a user copy.
function InitializeSetup(): Boolean;
var
  Base, Launcher, Manifest: String;
  ResultCode: Integer;
begin
  Result := True;
  if WizardSilent or IsAdmin or FileExists(GetEnv('USERPROFILE') + '\.stillon-location') then Exit;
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
