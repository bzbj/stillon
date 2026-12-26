$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$src = Join-Path $root 'packaging/windows'
New-Item -ItemType Directory -Path (Join-Path $root 'dist/desktop/reports') -Force | Out-Null
# Render a synthetic upgrade without touching the runner's installed services.
$compiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
$probe = Join-Path $env:RUNNER_TEMP 'StillOn-UI-Test.exe'
& $compiler /nologo /codepage:65001 /target:winexe /platform:anycpu /define:UI_TEST "/win32manifest:$src\Launcher.manifest" /reference:System.Windows.Forms.dll /reference:System.Drawing.dll /reference:System.Web.Extensions.dll "/out:$probe" "$src\Launcher.cs" "$src\InstalledPayload.cs" "$src\Launcher.test.cs"
if ($LASTEXITCODE -ne 0) { throw 'UI probe did not compile' }
Copy-Item packaging/windows/StillOn.exe.config "$probe.config"
foreach ($dpi in 96,120,144,168,192) {
  $env:STILLON_TEST_DPI = "$dpi"
  $render = Start-Process -FilePath $probe -WorkingDirectory $root -PassThru
  if (-not $render.WaitForExit(45000)) { $render.Kill(); throw "UI probe timed out at $dpi DPI" }
  if ($render.ExitCode -ne 0) { throw "UI probe failed at $dpi DPI" }
  foreach ($screen in 'confirmation','copy','backup','waiting','direct','rollback') {
    if (-not (Test-Path "dist/desktop/reports/$screen-$dpi.png")) { throw "Missing $screen preview at $dpi DPI" }
  }
}
