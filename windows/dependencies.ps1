function Get-VerifiedPackage($name,$url,$sha) {
    $file = Join-Path $cache "$name.zip"
    if (!(Test-Path $file)) { Invoke-WebRequest -UseBasicParsing $url -OutFile $file }
    if ((Get-FileHash $file).Hash -ne $sha) { throw "Package verification failed: $file" }
    Expand-Archive $file "$cache\$name" -Force
}
Get-VerifiedPackage qrcoder 'https://api.nuget.org/v3-flatcontainer/qrcoder/1.6.0/qrcoder.1.6.0.nupkg' 'D84BFFE9DECF1FA2B8755610407959F998209029C3B6B95A1B282CEB9983A36F'
Get-VerifiedPackage bouncycastle.cryptography 'https://api.nuget.org/v3-flatcontainer/bouncycastle.cryptography/2.5.1/bouncycastle.cryptography.2.5.1.nupkg' '2120DDF1F4BAFDC2092170450DDEC5DC5434C335A4028E2BF1DBF271BF224FA7'
$qr = "$cache\qrcoder\lib\net40\QRCoder.dll"
$bc = "$cache\bouncycastle.cryptography\lib\net461\BouncyCastle.Cryptography.dll"
Copy-Item $qr,$bc,"$PSScriptRoot\QRCoder-LICENSE.txt","$cache\bouncycastle.cryptography\LICENSE.md","$root\THIRD-PARTY-NOTICES.md" $out -Force
$refs += @("/r:$qr","/r:$bc")
# Consume the same verified Linux bundle as mac/build.sh. Do not rebuild it here.
New-Item -ItemType Directory -Force "$out\remote","$out\static","$scratch\vendor" | Out-Null
foreach ($name in 'bootstrap.py','server.tar.gz','SHA256SUMS') {
    $source = Join-Path $RemoteDir $name
    if (!(Test-Path -LiteralPath $source -PathType Leaf)) { throw "Missing $source. Build scripts/build-remote.sh first or pass -RemoteDir." }
    Copy-Item -LiteralPath $source -Destination "$out\remote"
}
$sums = Get-Content -LiteralPath "$out\remote\SHA256SUMS"
$digests = @{}
foreach ($name in 'bootstrap.py','server.tar.gz') {
    $digest = (Get-FileHash -Algorithm SHA256 -LiteralPath "$out\remote\$name").Hash.ToLowerInvariant()
    if ($sums -notcontains "$digest  $name") { throw "Invalid remote checksum for $name" }
    $digests[$name] = $digest
}
$clientVersion = (Get-Content -Raw "$root\packaging\package.json" | ConvertFrom-Json).version
$entry = tar -xOzf "$out\remote\server.tar.gz" manifest.json
if ($LASTEXITCODE) { throw 'Missing remote manifest' }
$manifest = ($entry -join ' ') | ConvertFrom-Json
if ($clientVersion -cnotmatch '^\d+\.\d+\.\d+(-(?:beta|rc)\.[1-9][0-9]{0,8})?$' -or $manifest.version -cne $clientVersion -or $manifest.protocol -ne 1) {
    throw "Expected protocol 1 service $clientVersion, got $($manifest.version) (protocol $($manifest.protocol))"
}
# Pin both verified files in the executable so replacement after packaging fails at runtime.
@"
internal static class Bundle {
    internal const string Version="$clientVersion";
    internal const string BootstrapHash="$($digests['bootstrap.py'])";
    internal const string ServerHash="$($digests['server.tar.gz'])";
}
"@ | Set-Content -Encoding ASCII -LiteralPath "$scratch\Bundle.cs"
# Keep local notes, screenshots and other files out of the distribution.
$assets = @(
    'agent-controls.js','delivery.js','app.js','approval.js','collaboration.js','conversation.js','file-actions.js','files.js','i18n.js',
    'index.html','markdown-editor.js','pdf-reader.js','preview.js','style.css',
    'side-chat.js','terminal-history.js','trash.js','va.png'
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
