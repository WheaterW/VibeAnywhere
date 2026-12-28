param([switch]$Test, [switch]$HiDpiPackage, [switch]$Stage, [string]$RemoteDir)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
if (!$RemoteDir) { $RemoteDir = Join-Path $root 'dist\remote' }
$destination = Join-Path $root 'dist\windows'
if ($HiDpiPackage) { $destination = Join-Path $root 'dist\windows-hidpi' }
$cache = Join-Path $root '.build'
if ($Stage) { $destination = Join-Path $cache 'publish\windows' }
New-Item -ItemType Directory -Force $cache,$destination,"$root\dist" | Out-Null
# Never archive an existing install, test directory or a user's local files.
$scratch = Join-Path $cache ('pack-' + [Guid]::NewGuid().ToString('N'))
$out = Join-Path $scratch 'windows'
New-Item -ItemType Directory -Path $out | Out-Null
try {
    $version = '1.0.2903.40'
    $zip = Join-Path $cache "webview-$version.zip"
    $sdk = Join-Path $cache "webview-$version"
    if (!(Test-Path $zip)) {
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        Invoke-WebRequest -UseBasicParsing "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$version/microsoft.web.webview2.$version.nupkg" -OutFile $zip
    }
    if ((Get-FileHash $zip).Hash -ne 'EF128016DD1E51C59178C827ED5B8AA3322C57AFA8675D930F8109505542AD74') {
        throw "Invalid WebView2 package: $zip"
    }
    Expand-Archive $zip $sdk -Force
    $core = Join-Path $sdk 'lib\net462\Microsoft.Web.WebView2.Core.dll'
    $forms = Join-Path $sdk 'lib\net462\Microsoft.Web.WebView2.WinForms.dll'
    Copy-Item $core,$forms,"$sdk\runtimes\win-x64\native\WebView2Loader.dll","$root\docs\examples\workspaces.json" $out -Force
    Copy-Item "$sdk\LICENSE.txt" "$out\WebView2-LICENSE.txt" -Force
    Copy-Item "$sdk\NOTICE.txt" "$out\WebView2-NOTICE.txt" -Force
    Copy-Item "$root\LICENSE","$root\NOTICE","$PSScriptRoot\README.md","$PSScriptRoot\README.en.md" $out -Force
    $csc = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
    $refs = @("/r:$core","/r:$forms",'/r:System.Web.Extensions.dll','/r:System.Net.Http.dll')
    . "$PSScriptRoot\dependencies.ps1"
    . "$PSScriptRoot\icon.ps1"
    $exe = Join-Path $out 'VibeAnywhere.exe'
    $sources = @(
        'Bridge.cs','Browser.cs','ClientUpdates.cs','Dialogs.cs','Main.cs','Phone.cs',
        'Preferences.cs','Previews.cs','Recovery.cs','Remote.cs','Tunnel.cs','Workspace.cs'
    ) | ForEach-Object { Join-Path $PSScriptRoot $_ }
    $sources += "$scratch\Bundle.cs"
    & $csc /nologo /codepage:65001 /platform:x64 "/win32manifest:$PSScriptRoot\app.manifest" "/win32icon:$icon" /target:winexe /optimize+ "/out:$exe" @refs @sources
    if ($LASTEXITCODE) { throw 'Compilation failed' }
    Copy-Item "$PSScriptRoot\app.config" "$exe.config" -Force
    if ($Test) {
        $tester = Join-Path $cache 'WindowsTests.exe'
        & $csc /nologo /codepage:65001 /platform:x64 "/win32manifest:$PSScriptRoot\app.manifest" /target:exe /main:Tests "/out:$tester" @refs @sources "$PSScriptRoot\tests\Tests.cs"
        if ($LASTEXITCODE) { throw 'Test compilation failed' }
        Copy-Item "$out\static","$out\remote" $cache -Recurse -Force
        Copy-Item "$out\*.dll","$out\workspaces.json" $cache -Force
        Copy-Item "$PSScriptRoot\app.config" "$tester.config" -Force
        & $tester
        if ($LASTEXITCODE) { throw 'Windows tests failed' }
    }
    $release = (Get-Item -LiteralPath $exe).VersionInfo.ProductVersion
    if ($release -cnotmatch '^\d+\.\d+\.\d+(-(?:beta|rc)\.[1-9][0-9]{0,8})?$') { throw 'Invalid client version' }
    $package = "vibe-anywhere-$release-windows-x64.zip"
    # Reproducible Linux archives use 1970 timestamps. ZIP starts at 1980.
    $zipEpoch = [datetime]::new(1980, 1, 2)
    Get-ChildItem -LiteralPath $out -Force -Recurse | Where-Object { $_.LastWriteTime -lt $zipEpoch } | ForEach-Object {
        $_.LastWriteTime = $zipEpoch
    }
    Compress-Archive -LiteralPath $out -DestinationPath "$scratch\$package"
    Copy-Item -LiteralPath "$scratch\$package" -Destination "$root\dist" -Force
    Copy-Item -Path "$out\*" -Destination $destination -Recurse -Force
    Write-Output (Join-Path $destination 'VibeAnywhere.exe')
} finally {
    $created = (Resolve-Path -LiteralPath $scratch).Path
    if ($created -eq $scratch -and (Split-Path $created) -eq (Resolve-Path -LiteralPath "$root\.build").Path -and
        (Split-Path $created -Leaf) -match '^pack-[a-f0-9]{32}$') {
        Remove-Item -LiteralPath $created -Recurse -Force
    }
}
