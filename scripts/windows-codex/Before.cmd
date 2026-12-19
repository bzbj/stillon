@echo off
setlocal
set "STILLON_TEST_SCRIPT=%~dp0verify-windows-codex-drives.ts"
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "$ErrorActionPreference='Stop'; $root=[IO.File]::ReadAllText((Join-Path $env:USERPROFILE '.stillon-location')); if ($root -notmatch '\AD:\\StillOn-[0-9a-f]{32}\z') {throw 'Expected StillOn on D.'}; $managed=Join-Path $root 'ManagedUpdates'; $runtime=(Get-Content -LiteralPath (Join-Path $managed 'control.json') -Raw | ConvertFrom-Json).runtime; if ([IO.Path]::GetDirectoryName($runtime) -ne (Join-Path $managed 'releases') -or [IO.Path]::GetFileName($runtime) -notmatch '^desktop-[a-z0-9-]+$') { throw 'Unexpected desktop runtime.' }; $bun=Join-Path $runtime 'runtime\bun.exe'; & $bun --no-env-file $env:STILLON_TEST_SCRIPT before; exit $LASTEXITCODE"
set "status=%errorlevel%"
pause
exit /b %status%
