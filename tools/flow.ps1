# End-to-end journey test on the GPU, in two parts that each run in their own browser within the timeout:
#   a: galaxy -> warp -> land -> fly -> dive -> back -> pick      b: galaxy jumps, black hole, links, favourites, quality, pinch, tour, context loss
# Prints each part's step log; screenshots in _shots\flow_a.png and _shots\flow_b.png.
param([int]$timeout = 60, [string]$hash = '', [ValidateSet('a','b','all')][string]$part = 'all')
. "$PSScriptRoot\chrome.ps1"
$root = Split-Path $PSScriptRoot -Parent
$h = [IO.File]::ReadAllText("$root\index.html")
$h = $h.Replace('<script src="js/main.js"></script>', '<script>localStorage.clear();</script><script src="js/main.js"></script><script src="tools/flow.js"></script>')
[IO.File]::WriteAllText("$root\_flow.html", $h, [Text.UTF8Encoding]::new($false))
New-Item -ItemType Directory -Force -Path "$root\_shots" | Out-Null
foreach ($pt in $(if ($part -eq 'all') { 'a','b' } else { $part })) {
  $png = "$root\_shots\flow_$pt.png"; Remove-Item $png -ErrorAction SilentlyContinue
  $r = Invoke-ChromeCapture -Url "file:///$($root -replace '\\','/')/_flow.html#nosound&part=$pt$(if ($hash) { '&' + $hash })" -Png $png -Size '900,560' -WaitFor "document.title.includes('DONE')" -Eval 'document.title' -TimeoutSec $timeout
  "flow $pt"
  if ($r.Value) { $r.Value -split ' > ' | ForEach-Object { "  $_" } }
  "flow $pt : $(if ($r.Error) { 'FAILED ' + $r.Error } elseif ($r.TimedOut) { "TIMEOUT after $($r.Seconds)s (killed $($r.Killed))" } else { "finished in $($r.Seconds)s" })"
}
Remove-Item "$root\_flow.html" -ErrorAction SilentlyContinue