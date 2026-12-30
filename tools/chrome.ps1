# Shared headless-Chrome launcher for the test scripts (dot-source this file).
# - renders WebGL on the real GPU (ANGLE/D3D11), not SwiftShader
# - every Chrome process of the run is set to BelowNormal priority
# - after $TimeoutSec only this run's Chrome processes (matched by a private profile folder) are killed
# - drives the page over the DevTools protocol: wait for a JS condition, evaluate JS, capture a screenshot
$script:ChromeExe = "C:\Program Files\Google\Chrome\Application\chrome.exe"

function Get-RunProcesses([string]$ProfileDir){
  @(Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -and $_.CommandLine.Contains($ProfileDir) })
}
function Set-RunPriority([string]$ProfileDir, [hashtable]$Done){
  foreach ($c in Get-RunProcesses $ProfileDir){
    $id = [int]$c.ProcessId
    if (-not $Done.ContainsKey($id)){ try { (Get-Process -Id $id -ErrorAction Stop).PriorityClass = 'BelowNormal'; $Done[$id] = 1 } catch {} }
  }
}

# minimal CDP client over System.Net.WebSockets
function New-Cdp([string]$WsUrl){
  $ws = New-Object System.Net.WebSockets.ClientWebSocket
  $ws.ConnectAsync([Uri]$WsUrl, [Threading.CancellationToken]::None).Wait(10000) | Out-Null
  [pscustomobject]@{ Ws = $ws; Id = 0; Pending = $null; Buf = (New-Object byte[] 1048576); Acc = (New-Object IO.MemoryStream) }
}
function Invoke-Cdp($Cdp, [string]$Method, [hashtable]$Params = @{}, [int]$TimeoutMs = 20000){
  $Cdp.Id++; $id = $Cdp.Id
  $msg = @{ id = $id; method = $Method; params = $Params } | ConvertTo-Json -Depth 8 -Compress
  $bytes = [Text.Encoding]::UTF8.GetBytes($msg)
  $Cdp.Ws.SendAsync([ArraySegment[byte]]::new($bytes), 'Text', $true, [Threading.CancellationToken]::None).Wait($TimeoutMs) | Out-Null
  $sw = [Diagnostics.Stopwatch]::StartNew()
  while ($sw.ElapsedMilliseconds -lt $TimeoutMs){
    # a receive that timed out earlier stays pending on $Cdp and is resumed here (only one receive may be outstanding)
    if (-not $Cdp.Pending){ $Cdp.Pending = $Cdp.Ws.ReceiveAsync([ArraySegment[byte]]::new($Cdp.Buf), [Threading.CancellationToken]::None) }
    $left = [Math]::Max(50, $TimeoutMs - $sw.ElapsedMilliseconds)
    try { if (-not $Cdp.Pending.Wait([int]$left)) { return $null } } catch { $Cdp.Pending = $null; return $null }
    $res = $Cdp.Pending.Result; $Cdp.Pending = $null
    $Cdp.Acc.Write($Cdp.Buf, 0, $res.Count)
    if (-not $res.EndOfMessage) { continue }
    $text = [Text.Encoding]::UTF8.GetString($Cdp.Acc.ToArray()); $Cdp.Acc.SetLength(0)
    if ($text -match ('^\{"id":' + $id + '[,}]')) { return ($text | ConvertFrom-Json) }
  }
  $null
}
function Invoke-CdpEval($Cdp, [string]$Expr, [int]$TimeoutMs = 20000){
  $r = Invoke-Cdp $Cdp 'Runtime.evaluate' @{ expression = $Expr; returnByValue = $true; awaitPromise = $true } $TimeoutMs
  if ($r -and $r.result -and $r.result.result) { return $r.result.result.value } $null
}

# Open $Url, wait until $WaitFor (JS expression) is truthy or $WaitMs passed, then optionally evaluate $Eval and save $Png.
function Invoke-ChromeCapture {
  param([Parameter(Mandatory)][string]$Url, [string]$Png, [string]$Size = '1280,760', [int]$WaitMs = 3000,
        [string]$WaitFor = '', [string]$Eval = '', [int]$TimeoutSec = 60)
  $dir = Join-Path $env:TEMP ("kiro_bb_" + [guid]::NewGuid().ToString('N'))
  $port = Get-Random -Minimum 20000 -Maximum 40000
  # leftovers of runs whose controlling shell was killed before its cleanup ran: test Chrome older than 3 minutes
  $stale = (Get-Date).AddMinutes(-3)
  Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -and $_.CommandLine.Contains('kiro_bb_') -and $_.CreationDate -lt $stale } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  # independent watchdog: kills this run's Chrome even if this shell dies before the finally block
  $wd = "Start-Sleep -Seconds $($TimeoutSec + 20); Get-CimInstance Win32_Process -Filter `"Name='chrome.exe'`" | Where-Object { `$_.CommandLine -and `$_.CommandLine.Contains('$dir') } | ForEach-Object { Stop-Process -Id `$_.ProcessId -Force -ErrorAction SilentlyContinue }"
  $enc = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($wd))
  try { Start-Process powershell -WindowStyle Hidden -ArgumentList "-NoProfile -NonInteractive -EncodedCommand $enc" | Out-Null } catch {}
  $w, $h = $Size.Split(',')
  $all = @('--headless=new', "--user-data-dir=$dir", "--remote-debugging-port=$port", '--no-first-run', '--no-default-browser-check',
           '--enable-gpu', '--use-angle=d3d11', '--ignore-gpu-blocklist', "--window-size=$Size", 'about:blank')
  $argLine = ($all | ForEach-Object { if ($_ -match '[\s&]') { '"' + $_ + '"' } else { $_ } }) -join ' '
  $sw = [Diagnostics.Stopwatch]::StartNew(); $lowered = @{}
  $p = Start-Process -FilePath $script:ChromeExe -ArgumentList $argLine -PassThru -WindowStyle Hidden -RedirectStandardOutput "$dir.out.log" -RedirectStandardError "$dir.err.log"
  try { $p.PriorityClass = 'BelowNormal'; $lowered[$p.Id] = 1 } catch {}
  $res = [pscustomobject]@{ TimedOut = $false; Seconds = 0; Killed = 0; Lowered = 0; Value = $null; Saved = $false; Error = $null }
  $over = { $sw.Elapsed.TotalSeconds -ge $TimeoutSec }
  try {
    # wait for the DevTools endpoint and a page target
    $target = $null
    while (-not $target -and -not (& $over)){
      Set-RunPriority $dir $lowered
      try { $target = (Invoke-RestMethod "http://127.0.0.1:$port/json/list" -TimeoutSec 2) | Where-Object { $_.type -eq 'page' } | Select-Object -First 1 } catch {}
      if (-not $target) { Start-Sleep -Milliseconds 200 }
    }
    if (-not $target) { throw 'devtools endpoint not reachable' }
    $cdp = New-Cdp $target.webSocketDebuggerUrl
    Invoke-Cdp $cdp 'Emulation.setDeviceMetricsOverride' @{ width = [int]$w; height = [int]$h; deviceScaleFactor = 1; mobile = $false } | Out-Null
    Invoke-Cdp $cdp 'Page.navigate' @{ url = $Url } | Out-Null
    $t0 = $sw.Elapsed.TotalMilliseconds
    while (-not (& $over)){
      Set-RunPriority $dir $lowered
      $elapsed = $sw.Elapsed.TotalMilliseconds - $t0
      if ($WaitFor){ $ok = Invoke-CdpEval $cdp "!!($WaitFor)" ([int][Math]::Min(5000, [Math]::Max(300, ($TimeoutSec - $sw.Elapsed.TotalSeconds) * 1000))); if ($ok -and $elapsed -ge 300) { break } }
      elseif ($elapsed -ge $WaitMs) { break }
      if ($WaitFor -and $elapsed -ge $WaitMs -and $WaitMs -gt 0 -and $false) { break }
      Start-Sleep -Milliseconds 400
    }
    if (& $over) { $res.TimedOut = $true }
    # never run much past the limit: leave at most ~4 s for the final eval + screenshot
    $budget = [int][Math]::Max(1500, [Math]::Min(10000, ($TimeoutSec + 4 - $sw.Elapsed.TotalSeconds) * 1000 / 2))
    if ($Eval) { $res.Value = Invoke-CdpEval $cdp $Eval $budget }
    if ($Png){
      $shot = Invoke-Cdp $cdp 'Page.captureScreenshot' @{ format = 'png' } $budget
      if ($shot -and $shot.result.data){ [IO.File]::WriteAllBytes($Png, [Convert]::FromBase64String($shot.result.data)); $res.Saved = $true }
    }
    try { Invoke-Cdp $cdp 'Browser.close' @{} 3000 | Out-Null } catch {}
  } catch { $res.Error = $_.Exception.Message }
  finally {
    Start-Sleep -Milliseconds 400
    $left = Get-RunProcesses $dir
    foreach ($c in $left){ Stop-Process -Id $c.ProcessId -Force -ErrorAction SilentlyContinue }
    Start-Sleep -Milliseconds 300
    Remove-Item $dir, "$dir.out.log", "$dir.err.log" -Recurse -Force -ErrorAction SilentlyContinue
    $res.Killed = $left.Count; $res.Lowered = $lowered.Count; $res.Seconds = [math]::Round($sw.Elapsed.TotalSeconds, 1)
  }
  $res
}
