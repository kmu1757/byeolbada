# Screenshot regression test: renders a fixed set of scenes on the GPU (one at a time) and compares each with its
# reference image in tools\regress\ref. Frames are not bit-exact (clouds drift, TAA jitter, wildlife), so both images are
# shrunk to 80x48 and compared there: a scene fails when the mean difference or a block's difference passes a threshold.
# Usage: regress.ps1 [-update] [-only name1,name2] [-mean 6] [-block 60]
#   -update  accept the current renders as the new references (also used for the first run)
# Writes tools\regress\new\<scene>.png and, for failures, tools\regress\diff\<scene>.png (difference x4).
param([switch]$update, [string[]]$only = @(), [double]$mean = 6, [double]$block = 60)
Add-Type -AssemblyName System.Drawing
$root = Split-Path $PSScriptRoot -Parent
$dir = Join-Path $PSScriptRoot 'regress'; $ref = Join-Path $dir 'ref'; $new = Join-Path $dir 'new'; $dif = Join-Path $dir 'diff'
New-Item -ItemType Directory -Force -Path $ref, $new, $dif | Out-Null
$photo = "document.body.classList.add('photo'); var P=__app.PlanetView; P.daySpeed=0;"
$still = "var G=__app.GalaxyView, c=G.cam; G.orbit(0,0); c.yaw=c.tYaw=.6; c.dist=c.tDist; c.pitch=c.tPitch; c.target=c.tTarget.slice();"
$hold = "new Promise(function(r){ setTimeout(function(){ r(1); }, 1500); })"
$scenes = [ordered]@{
  galaxy   = @('auto', "(function(){ document.body.classList.add('photo'); $still return $hold; })()")
  system   = @('auto&s=4', "(function(){ document.body.classList.add('photo'); var S=__app.SystemView; S.enter(S.star, { time: 0 }); S.timeScale=0; return $hold; })()")
  orbit    = @('auto&p=5,3', "(function(){ $photo return $hold; })()")
  eco      = @('auto&p=4,4,0.003&at=-10,0&pitch=-0.15', "(function(){ $photo return $hold; })()")
  lava     = @('auto&p=0,0,0.03&pitch=-0.3', "(function(){ $photo return $hold; })()")
  gas      = @('auto&p=7,7', "(function(){ $photo return $hold; })()")
  rings    = @('auto&p=4,5,0.003&at=25,40&pitch=0.35&hd=3.14', "(function(){ $photo P.sunTo(15); return $hold; })()")
  blackhole= @('auto&gd=1.6,0.0', "(function(){ document.body.classList.add('photo'); $still return $hold; })()")
}
function Small([string]$png){
  $src = [Drawing.Image]::FromFile($png); $bmp = New-Object Drawing.Bitmap 80, 48
  $g = [Drawing.Graphics]::FromImage($bmp); $g.InterpolationMode = 'HighQualityBicubic'; $g.DrawImage($src, 0, 0, 80, 48); $g.Dispose(); $src.Dispose()
  return $bmp
}
$fail = 0; $t0 = Get-Date
foreach ($name in $scenes.Keys){
  if ($only.Count -and $only -notcontains $name){ continue }
  $h, $e = $scenes[$name]
  $out = ''; for ($try = 0; $try -lt 2; $try++){                                   # the first render after an edit is sometimes empty
    $out = & (Join-Path $PSScriptRoot 'shot.ps1') -name "rg_$name" -hash $h -size '800,475' -eval $e
    if (Test-Path (Join-Path $root "_shots\rg_$name.png")){ break } }
  $png = Join-Path $root "_shots\rg_$name.png"
  if (!(Test-Path $png)){ "{0,-10} NO IMAGE  {1}" -f $name, ($out -join ' '); $fail++; continue }
  if ($out -match 'PAGE ERROR'){ "{0,-10} PAGE ERROR  {1}" -f $name, ($out -join ' '); $fail++ }
  Move-Item $png (Join-Path $new "$name.png") -Force
  $rp = Join-Path $ref "$name.png"
  if ($update -or !(Test-Path $rp)){ Copy-Item (Join-Path $new "$name.png") $rp -Force; "{0,-10} reference saved" -f $name; continue }
  $a = Small $rp; $b = Small (Join-Path $new "$name.png"); $d = New-Object Drawing.Bitmap 80, 48
  $sum = 0.0; $worst = 0.0
  for ($y = 0; $y -lt 48; $y++){ for ($x = 0; $x -lt 80; $x++){
    $p = $a.GetPixel($x, $y); $q = $b.GetPixel($x, $y)
    $v = ([Math]::Abs($p.R - $q.R) + [Math]::Abs($p.G - $q.G) + [Math]::Abs($p.B - $q.B)) / 3.0
    $sum += $v; if ($v -gt $worst){ $worst = $v }
    $k = [int][Math]::Min(255, $v*4); $d.SetPixel($x, $y, [Drawing.Color]::FromArgb($k, $k, $k)) } }
  $m = $sum / (80*48); $ok = $m -le $mean -and $worst -le $block
  if (!$ok){ $fail++; $d.Save((Join-Path $dif "$name.png")) }
  $a.Dispose(); $b.Dispose(); $d.Dispose()
  "{0,-10} {1}  mean {2,5:N2}  worst block {3,6:N1}" -f $name, $(if ($ok) { 'ok  ' } else { 'FAIL' }), $m, $worst
}
"{0} failed, {1:N0}s" -f $fail, ((Get-Date) - $t0).TotalSeconds
