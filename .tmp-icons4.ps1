Add-Type -AssemblyName System.Drawing

$src = 'd:\project\desktop\assets\icon.png'
$bmp = [System.Drawing.Bitmap]::FromFile($src)
$w = $bmp.Width; $h = $bmp.Height

# 找深色圆角方形本体的边界（排除外发光）
$minX = $w; $minY = $h; $maxX = 0; $maxY = 0
for ($y = 0; $y -lt $h; $y += 1) {
  for ($x = 0; $x -lt $w; $x += 1) {
    $c = $bmp.GetPixel($x, $y)
    if ($c.A -lt 8) { continue }
    $maxc = [Math]::Max($c.R, [Math]::Max($c.G, $c.B))
    if ($maxc -lt 140) {
      if ($x -lt $minX) { $minX = $x }
      if ($x -gt $maxX) { $maxX = $x }
      if ($y -lt $minY) { $minY = $y }
      if ($y -gt $maxY) { $maxY = $y }
    }
  }
}
$cw = $maxX - $minX + 1; $ch = $maxY - $minY + 1
$side = [Math]::Min($cw, $ch)
$sx = $minX + [int](($cw - $side) / 2)
$sy = $minY + [int](($ch - $side) / 2)
Write-Output "dark bbox=$minX,$minY - $maxX,$maxY side=$side"

$master = New-Object System.Drawing.Bitmap 1024, 1024, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
$g = [System.Drawing.Graphics]::FromImage($master)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
$path = New-Object System.Drawing.Drawing2D.GraphicsPath
$r = 210
$d = $r * 2
$path.AddArc(0, 0, $d, $d, 180, 90)
$path.AddArc(1024 - $d, 0, $d, $d, 270, 90)
$path.AddArc(1024 - $d, 1024 - $d, $d, $d, 0, 90)
$path.AddArc(0, 1024 - $d, $d, $d, 90, 90)
$path.CloseFigure()
$g.SetClip($path)
$g.DrawImage($bmp, (New-Object System.Drawing.Rectangle 0, 0, 1024, 1024), (New-Object System.Drawing.Rectangle $sx, $sy, $side, $side), [System.Drawing.GraphicsUnit]::Pixel)
$g.Dispose()
$bmp.Dispose()

function Save-Resized($srcBmp, $size, $path) {
  $dst = New-Object System.Drawing.Bitmap $size, $size, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $gg = [System.Drawing.Graphics]::FromImage($dst)
  $gg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $gg.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $gg.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $gg.DrawImage($srcBmp, 0, 0, $size, $size)
  $gg.Dispose()
  $dst.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
  $dst.Dispose()
}

Save-Resized $master 1024 'd:\project\desktop\assets\icon.png'
Save-Resized $master 256 'd:\project\desktop\assets\icon-256.png'
Save-Resized $master 512 'd:\project\server\public\icon-512.png'

$legacy = @{ 'mdpi' = 48; 'hdpi' = 72; 'xhdpi' = 96; 'xxhdpi' = 144; 'xxxhdpi' = 192 }
foreach ($k in $legacy.Keys) {
  $dir = "d:\project\android\app\src\main\res\mipmap-$k"
  Save-Resized $master $legacy[$k] "$dir\ic_launcher.png"
  Save-Resized $master $legacy[$k] "$dir\ic_launcher_round.png"
  Save-Resized $master $legacy[$k] "$dir\ic_app.png"
}
$fg = @{ 'mdpi' = 108; 'hdpi' = 162; 'xhdpi' = 216; 'xxhdpi' = 324; 'xxxhdpi' = 432 }
foreach ($k in $fg.Keys) {
  $dir = "d:\project\android\app\src\main\res\mipmap-$k"
  Save-Resized $master $fg[$k] "$dir\ic_launcher_fg.png"
}

$master.Dispose()
Write-Output 'final icons generated'
