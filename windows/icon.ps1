# ICNS and ICO both accept PNG frames. Copy the original pixels without resampling.
$icns = [IO.File]::ReadAllBytes("$root\mac\Resources\VibeAnywhere.icns")
$frames = @{}
for ($i=8; $i -lt $icns.Length; $i+=$length) {
    $length = [Net.IPAddress]::NetworkToHostOrder([BitConverter]::ToInt32($icns,$i+4))
    if ($length -lt 8 -or $i+$length -gt $icns.Length) { throw 'Invalid icon resource' }
    $kind = [Text.Encoding]::ASCII.GetString($icns,$i,4)
    $width = @{ic11=32;ic12=64;ic07=128;ic08=256}[$kind]
    if ($width) { $frames[$width]=[byte[]]$icns[($i+8)..($i+$length-1)] }
}
$icon = Join-Path $cache 'app.ico'
$writer = [IO.BinaryWriter]::new([IO.File]::Create($icon))
try {
    $writer.Write([uint16]0)
    $writer.Write([uint16]1)
    $writer.Write([uint16]4)
    $offset = 70
    foreach ($width in 32,64,128,256) {
        $writer.Write([byte]($width%256))
        $writer.Write([byte]($width%256))
        $writer.Write([uint16]0)
        $writer.Write([uint16]1)
        $writer.Write([uint16]32)
        $writer.Write([int]$frames[$width].Length)
        $writer.Write([int]$offset)
        $offset += $frames[$width].Length
    }
    foreach ($width in 32,64,128,256) { $writer.Write([byte[]]$frames[$width]) }
} finally { $writer.Dispose() }
