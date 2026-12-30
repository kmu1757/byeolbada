# GPU-time benchmark of fixed planet-view scenes (median of 60 frames of the ray-march at a locked render scale of 0.6).
# Usage: bench.ps1 [-set all|low|eco] [-extra '&nocoarse']   (extra is appended to every deep link, e.g. a debug switch)
param([string]$set = 'all', [string]$extra = '')
$e = 'new Promise(function(res){ var a = [], n = 0; function tick(){ var s = __app.PlanetView.stats(); if (s.gpuMs != null) a.push(s.gpuMs); if (++n < 60) requestAnimationFrame(tick); else { a.sort(function(x, y){ return x - y; }); res({ gpuMed: Math.round(a[a.length >> 1]*10)/10, low: s.low }); } } requestAnimationFrame(tick); })'
$L = 'auto&p=5,3,0.004&pitch=-0.12&sunadd=1.1&scale=0.6'
$Eco = 'auto&p=4,4,0.003&at=-10,0&pitch=-0.15&scale=0.6'
$sets = @{
  low = @(,@('b_low', $L));
  eco = @(,@('b_eco', $Eco));
  all = @(@('b_orbit','auto&p=5,3&scale=0.6'), @('b_mid','auto&p=5,3,0.05&pitch=-0.5&sunadd=0.9&scale=0.6'), @('b_low', $L), @('b_lava','auto&p=0,0,0.03&pitch=-0.3&scale=0.6'), @('b_ice','auto&p=2,1,0.03&pitch=-0.3&scale=0.6'), @('b_eco', $Eco), @('b_gas','auto&p=7,7&scale=0.6'));
}
foreach ($c in $sets[$set]) { & "$PSScriptRoot\shot.ps1" -name $c[0] -hash ($c[1] + $extra) -wait 2000 -eval $e -timeout 60 }