# Measure GPU (ANGLE/D3D11) shader compile time for every program. Prints console lines from the page.
param([string]$only = '', [int]$timeout = 60)
$root = Split-Path $PSScriptRoot -Parent
$dir = Join-Path $env:TEMP ("kiro_bb_" + [guid]::NewGuid().ToString('N'))
$log = "$dir.err.log"
$url = "file:///" + ($root -replace '\\','/') + "/tools/compile.html" + $(if ($only) { "#$only" } else { '' })
$args = "--headless=new --user-data-dir=`"$dir`" --no-first-run --enable-gpu --use-angle=d3d11 --ignore-gpu-blocklist --enable-logging=stderr --v=0 --timeout=$(($timeout-5)*1000) --screenshot=`"$dir.png`" `"$url`""
$p = Start-Process "C:\Program Files\Google\Chrome\Application\chrome.exe" -ArgumentList $args -PassThru -WindowStyle Hidden -RedirectStandardError $log -RedirectStandardOutput "$dir.out.log"
try { $p.PriorityClass = 'BelowNormal' } catch {}
$sw = [Diagnostics.Stopwatch]::StartNew()
while (-not $p.HasExited -and $sw.Elapsed.TotalSeconds -lt $timeout) {
  Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($dir) } | ForEach-Object { try { (Get-Process -Id $_.ProcessId -ErrorAction Stop).PriorityClass = 'BelowNormal' } catch {} }
  if ((Test-Path $log) -and (Select-String -Path $log -Pattern 'COMPILE DONE' -Quiet)) { break }
  Start-Sleep -Milliseconds 700
}
$timedOut = -not $p.HasExited -and -not ((Test-Path $log) -and (Select-String -Path $log -Pattern 'COMPILE DONE' -Quiet))
Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($dir) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep -Milliseconds 300
if (Test-Path $log) { Select-String -Path $log -Pattern '"COMPILE (.*)' | ForEach-Object { '  ' + ($_.Matches[0].Groups[1].Value -replace '", source.*$', '') } }   # error results span several lines: print their first line too
"elapsed $([int]$sw.Elapsed.TotalSeconds)s" + $(if ($timedOut) { ' (TIMEOUT, killed)' } else { '' })
Remove-Item $dir, $log, "$dir.out.log", "$dir.png" -Recurse -Force -ErrorAction SilentlyContinue
