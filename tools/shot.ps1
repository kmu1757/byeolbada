# Render a deep link headlessly on the GPU and save _shots\<name>.png.
# -wait: milliseconds to wait after load. Pages of this app also wait until their GPU shaders are compiled.
# Usage: shot.ps1 -name galaxy -hash "auto" [-wait 3000] [-size 1280,760] [-timeout 60] [-page index.html] [-eval "JS expression to print as JSON"]
param([string]$name, [string]$hash = '', [int]$wait = 3000, [string]$size = '1280,760', [int]$timeout = 60, [string]$page = 'index.html', [string]$eval = '')
. "$PSScriptRoot\chrome.ps1"
$root = Split-Path $PSScriptRoot -Parent
$out = Join-Path $root '_shots'
New-Item -ItemType Directory -Force -Path $out | Out-Null
$png = Join-Path $out "$name.png"; Remove-Item $png -ErrorAction SilentlyContinue
$url = "file:///" + ($root -replace '\\','/') + "/$page" + $(if ($hash) { "#$hash&nosound" } else { '#nosound' })
# for the app: ready = shaders compiled and $wait ms of rendering after that
$waitFor = if ($page -eq 'index.html') { "window.__app && (window.__ready = window.__ready || (window.__app.SystemView.ready() && window.__app.PlanetView.ready() ? performance.now() : 0)) && performance.now() - window.__ready > $wait" } else { '' }
$r = Invoke-ChromeCapture -Url $url -Png $png -Size $size -WaitMs $wait -WaitFor $waitFor -TimeoutSec $timeout `
       -Eval $(if ($eval) { "(function(){ var e = (document.getElementById('err')||{}).textContent||''; if (e) return e; try { return Promise.resolve($eval).then(function(v){ return 'VAL ' + JSON.stringify(v); }, function(x){ return 'EVAL ERROR ' + x; }); } catch (x) { return 'EVAL ERROR ' + x; } })()" } else { "(document.getElementById('err')||{}).textContent||''" })
$err = if ($r.Value -and $r.Value.StartsWith('VAL ')) { "`n  " + $r.Value.Substring(4) } elseif ($r.Value) { " PAGE ERROR: $($r.Value.Substring(0, [Math]::Min(400, $r.Value.Length)))" } else { '' }
$state = if ($r.Error) { "FAILED: $($r.Error)" } elseif ($r.TimedOut) { "TIMEOUT after $($r.Seconds)s (killed $($r.Killed) chrome processes)" } elseif ($r.Saved) { "ok ($($r.Seconds)s, $([int]((Get-Item $png).Length/1KB)) KB, $($r.Lowered) procs at BelowNormal)" } else { "no screenshot ($($r.Seconds)s)" }
"$name : $state$err"
