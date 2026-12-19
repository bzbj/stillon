@echo off
setlocal
cd /d "%USERPROFILE%" || exit /b 1
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "$ErrorActionPreference='Stop'; if ($env:CODEX_EXECUTABLE) { throw 'Remove the CLI override for this test.' }; $exe=(Get-Command codex.exe,codex.cmd -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source; if (!$exe) { $dir=Get-AppxPackage OpenAI.Codex | Where-Object { $_.PublisherId -in @('2p2nqsd0c76g0','3k8sg7r9htsxt') } | Sort-Object Version -Descending | Select-Object -First 1 -ExpandProperty InstallLocation; if ($dir) { $exe=Join-Path $dir 'app\resources\codex.exe' } }; if (!$exe -or !$exe.StartsWith('C:\',[StringComparison]::OrdinalIgnoreCase)) {throw 'Expected an existing Codex CLI on C.'}; $ErrorActionPreference='Continue'; & $exe login status *> $null; $ErrorActionPreference='Stop'; if ($LASTEXITCODE -ne 0) {throw 'An existing Codex login is required.'}; $file=Join-Path $env:USERPROFILE '.stillon-codex-test-baseline'; $stream=[IO.File]::Open($file,'CreateNew','Write'); try { $bytes=[Text.Encoding]::UTF8.GetBytes($exe); $stream.Write($bytes,0,$bytes.Length) } finally { $stream.Dispose() }; Write-Host 'PASS Existing Codex login on C. Install StillOn on D, then run Before.cmd.'"
set "status=%errorlevel%"
pause
exit /b %status%
