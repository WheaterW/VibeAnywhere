function Get-VerifiedPackage($name,$url,$sha) {
    $file = Join-Path $cache "$name.zip"
    if (!(Test-Path $file)) { Invoke-WebRequest -UseBasicParsing $url -OutFile $file }
    if ((Get-FileHash $file).Hash -ne $sha) { throw "Package verification failed: $file" }
    Expand-Archive $file "$cache\$name" -Force
}
Get-VerifiedPackage qrcoder 'https://api.nuget.org/v3-flatcontainer/qrcoder/1.6.0/qrcoder.1.6.0.nupkg' 'D84BFFE9DECF1FA2B8755610407959F998209029C3B6B95A1B282CEB9983A36F'
Get-VerifiedPackage bouncycastle.cryptography 'https://api.nuget.org/v3-flatcontainer/bouncycastle.cryptography/2.5.1/bouncycastle.cryptography.2.5.1.nupkg' '2120DDF1F4BAFDC2092170450DDEC5DC5434C335A4028E2BF1DBF271BF224FA7'
Get-VerifiedPackage 'vibe-anywhere-0.2.0-beta.24-remote' 'https://github.com/WheaterW/VibeAnywhere/releases/download/v0.2.0-beta.24/vibe-anywhere-0.2.0-beta.24-remote.zip' '8b3b07fd9a2f390549838f83a3b05717be7227baaa4f857da196d003a3e07eca'
$qr = "$cache\qrcoder\lib\net40\QRCoder.dll"
$bc = "$cache\bouncycastle.cryptography\lib\net461\BouncyCastle.Cryptography.dll"
Copy-Item $qr,$bc,"$PSScriptRoot\QRCoder-LICENSE.txt","$cache\bouncycastle.cryptography\LICENSE.md","$root\THIRD-PARTY-NOTICES.md" $out -Force
$refs += @("/r:$qr","/r:$bc")
$remote = "$cache\vibe-anywhere-0.2.0-beta.24-remote\remote-0.2.0-beta.24"
New-Item -ItemType Directory -Force "$out\remote","$out\static","$scratch\vendor" | Out-Null
Copy-Item -LiteralPath "$remote\server.tar.gz" -Destination "$out\remote"
# Bundle the reviewed bootstrap fix alongside the unmodified upstream server archive.
$source = [IO.File]::ReadAllText("$root\remote\bootstrap.py").Replace("`r`n","`n")
[IO.File]::WriteAllText("$out\remote\bootstrap.py",$source,[Text.UTF8Encoding]::new($false))
$hashes = foreach ($name in 'bootstrap.py','server.tar.gz') {
    $digest = (Get-FileHash "$out\remote\$name").Hash.ToLowerInvariant()
    if (![IO.File]::ReadAllText("$PSScriptRoot\Remote.cs").Contains($digest)) { throw "Unexpected hash for $name" }
    "$digest  $name"
}
[IO.File]::WriteAllText("$out\remote\SHA256SUMS",($hashes -join "`n")+"`n",[Text.Encoding]::ASCII)
# Keep local notes, screenshots and other files out of the distribution.
$assets = @(
    'app.js','approval.js','conversation.js','file-actions.js','files.js','i18n.js',
    'index.html','markdown-editor.js','pdf-reader.js','preview.js','style.css',
    'terminal-history.js','trash.js','va.png'
)
foreach ($asset in $assets) {
    Copy-Item -LiteralPath "$root\web\static\$asset" -Destination "$out\static"
}
tar -xf "$out\remote\server.tar.gz" -C "$scratch\vendor" node_modules
if ($LASTEXITCODE) { throw 'Unable to unpack workspace resources' }
$vendor = "$scratch\vendor\node_modules"
@{
  'xterm.css'='@xterm/xterm/css/xterm.css'
  'xterm.js'='@xterm/xterm/lib/xterm.js'
  'addon-fit.js'='@xterm/addon-fit/lib/addon-fit.js'
  'purify.js'='dompurify/dist/purify.min.js'
  'marked.js'='marked/lib/marked.umd.js'
  'katex.css'='katex/dist/katex.min.css'
  'katex.js'='katex/dist/katex.min.js'
}.GetEnumerator() | ForEach-Object { Copy-Item "$vendor\$($_.Value)" "$out\static\$($_.Key)" -Force }
Copy-Item "$vendor\katex\dist\fonts" "$out\static" -Recurse -Force
