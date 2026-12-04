Add-Type -AssemblyName System.Drawing

$src = 'd:\project\desktop\assets\icon.png'
$bmp = [System.Drawing.Bitmap]::FromFile($src)
$w = $bmp.Width; $h = $bmp.Height
$rect = New-Object System.Drawing.Rectangle 0, 0, $w, $h
$data = $bmp.LockBits($rect, [System.Drawing.Imaging.ImageLockMode]::ReadWrite, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
$len = $data.Stride * $h
$buf = New-Object byte[] $len
[System.Runtime.InteropServices.Marshal]::Copy($data.Scan0, $buf, 0, $len)

$sampleIdx = [int]($h * 0.10) * $data.Stride + [int]($w / 2) * 4
$bgB = $buf[$sampleIdx]; $bgG = $buf[$sampleIdx + 1]; $bgR = $buf[$sampleIdx + 2]
Write-Output ("bg=#{0:X2}{1:X2}{2:X2}" -f $bgR, $bgG, $bgB)

$minX = $w; $minY = $h; $maxX = 0; $maxY = 0
for ($y = 0; $y -lt $h; $y++) {
  $row = $y * $data.Stride
  for ($x = 0; $x -lt $w; $x++) {
    $i = $row + $x * 4
    $b = $buf[$i]; $g = $buf[$i + 1]; $r = $buf[$i + 2]; $a = $buf[$i + 3]
    $isWhite = ($r -ge 244 -and $g -ge 244 -and $b -ge 244)
    if ($a -gt 8 -and -not $isWhite) {
      $buf[$i + 3] = 255
      if ($x -lt $minX) { $minX = $x }
      if ($x -gt $maxX) { $maxX = $x }
      if ($y -lt $minY) { $minY = $y }
      if ($y -gt $maxY) { $maxY = $y }
    } else {
      $buf[$i + 3] = 0
    }
  }
}
[System.Runtime.InteropServices.Marshal]::Copy($buf, 0, $data.Scan0, $len)
$bmp.UnlockBits($data)
Write-Output "bbox=$minX,$minY - $maxX,$maxY"

$cw = $maxX - $minX + 1; $ch = $maxY - $minY + 1
$crop = New-Object System.Drawing.Bitmap $cw, $ch, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
$gc = [System.Drawing.Graphics]::FromImage($crop)
$gc.DrawImage($bmp, (New-Object System.Drawing.Rectangle 0, 0, $cw, $ch), (New-Object System.Drawing.Rectangle $minX, $minY, $cw, $ch), [System.Drawing.GraphicsUnit]::Pixel)
$gc.Dispose()
$bmp.Dispose()

function Save-Resized($srcBmp, $size, $path) {
  $dst = New-Object System.Drawing.Bitmap $size, $size, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($dst)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $g.DrawImage($srcBmp, 0, 0, $size, $size)
  $g.Dispose()
  $dst.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
  $dst.Dispose()
}

# 桌面 / PWA 主图标（全出血）
Save-Resized $crop 1024 'd:\project\desktop\assets\icon.png'
Save-Resized $crop 256 'd:\project\desktop\assets\icon-256.png'
Save-Resized $crop 512 'd:\project\server\public\icon-512.png'

# Android 传统图标（API<26 兜底）
$legacy = @{ 'mdpi' = 48; 'hdpi' = 72; 'xhdpi' = 96; 'xxhdpi' = 144; 'xxxhdpi' = 192 }
foreach ($k in $legacy.Keys) {
  $dir = "d:\project\android\app\src\main\res\mipmap-$k"
  Save-Resized $crop $legacy[$k] "$dir\ic_launcher.png"
  Save-Resized $crop $legacy[$k] "$dir\ic_launcher_round.png"
  Save-Resized $crop $legacy[$k] "$dir\ic_app.png"
}

# Android 自适应图标前景（108dp 画布）
$fg = @{ 'mdpi' = 108; 'hdpi' = 162; 'xhdpi' = 216; 'xxhdpi' = 324; 'xxxhdpi' = 432 }
foreach ($k in $fg.Keys) {
  $dir = "d:\project\android\app\src\main\res\mipmap-$k"
  Save-Resized $crop $fg[$k] "$dir\ic_launcher_fg.png"
}

$crop.Dispose()
Write-Output 'icons generated'
