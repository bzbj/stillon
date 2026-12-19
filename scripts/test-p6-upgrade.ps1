$ErrorActionPreference = 'Stop'
if ($env:CI -ne 'true') { throw 'Disposable Windows runner required' }
$directory = Join-Path "C:\" ("StillOn-app-" + [Guid]::NewGuid().ToString("N"))
$env:HOME = Join-Path "C:\" ("StillOn-user-" + [Guid]::NewGuid().ToString("N"))
$env:USERPROFILE = $env:HOME
$env:LOCALAPPDATA = Join-Path $env:HOME 'AppData/Local'
$root = Join-Path $env:LOCALAPPDATA 'StillOn/ManagedUpdates'
function Install-Preview($name) {
  $exe = Get-ChildItem "test-artifacts/$name/dist/desktop/release/*-setup.exe"
  $p = Start-Process -FilePath $exe.FullName -ArgumentList @('/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART',('/DIR="' + $directory + '"')) -Wait -PassThru
  if ($p.ExitCode -ne 0) { throw "Installer failed" }
}
New-Item -ItemType Directory -Path $env:LOCALAPPDATA -Force | Out-Null
Install-Preview before
& "$directory/payload/runtime/bun.exe" --no-env-file "$directory/payload/bin/desktop" --no-open
if ($LASTEXITCODE) { throw "Preview 5 failed" }
$old = (Get-Content "$root/desktop.json" -Raw | ConvertFrom-Json).runtime
$sentinel = Join-Path $env:HOME '.stillon/sentinel.txt'
Set-Content $sentinel 'preserve me'
$watch = [System.Diagnostics.Stopwatch]::StartNew()
Install-Preview after
$id = [Guid]::ParseExact((Get-Content "$directory/runtime.id" -Raw),'N')
$runtime = Join-Path $root ("releases/desktop-stage-" + $id.ToString("N"))
$env:STILLON_DESKTOP_SEED_PARENT = $directory
$savedHome = $env:USERPROFILE
$savedLocal = $env:LOCALAPPDATA
$env:USERPROFILE = Join-Path $env:RUNNER_TEMP 'fresh'
$env:LOCALAPPDATA = Join-Path $env:USERPROFILE 'AppData/Local'
$p = Start-Process -FilePath "$directory/StillOn.exe" -ArgumentList @('--prepare-storage','D') -Wait -PassThru
if ($p.ExitCode -ne 0) { throw "Cannot prepare D" }
$env:USERPROFILE = $savedHome
$env:LOCALAPPDATA = $savedLocal
$target = Get-Content "$directory/storage-choice.txt" -Raw
$env:STILLON_MOVE_PROFILE = $target
& "$runtime/runtime/bun.exe" --no-env-file "$runtime/bin/desktop" --no-open --update
if ($LASTEXITCODE) { throw "Preview 6 failed" }
$state = Get-Content "$root/state.json" -Raw | ConvertFrom-Json
if ($state.phase -ne 'succeeded' -or !$state.reuseProfile -or $state.backupReady) { throw "Unexpected data policy" }
if (Test-Path "$root/transactions/$($state.id)/data") { throw "Profile was duplicated" }
if ((Get-Content "$root/desktop.json" -Raw | ConvertFrom-Json).runtime -ne $runtime) { throw "Unexpected runtime copy" }
if (Test-Path $sentinel) { throw "Original still present" }
if ((Get-Content "$env:HOME/.stillon-data-location" -Raw) -ne $target) { throw "Marker mismatch" }
foreach ($folder in '.stillon','before-upgrade') {
  if ((Get-Content "$target/$folder/sentinel.txt" -Raw).Trim() -ne 'preserve me') { throw "Lost data" }
}
Remove-Item Env:STILLON_MOVE_PROFILE
& "$runtime/runtime/bun.exe" --no-env-file "$runtime/bin/desktop" --no-open
if ($LASTEXITCODE) { throw "Reopen failed" }
Write-Host "MOVE PASS $($watch.Elapsed.TotalSeconds) seconds"
