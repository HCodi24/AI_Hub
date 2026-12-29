# Build the MutiS desktop app:
#   dist\MutiS\                      portable folder ("MutiS.exe" window + ai-hub.exe server)
#   dist\MutiS_<version>_x64-setup.exe   installer (NSIS, installs for the current user, no admin needed)
# Steps: export the React UI (embedded into the server), build the server, then `tauri build` (window + installer).
# Update package: when the signing key exists (TAURI_SIGNING_PRIVATE_KEY, else %USERPROFILE%\.tauri\mutis-updater.key) the installer is
# signed and dist\latest.json is written; upload the installer, its .sig and latest.json to a GitHub Release tagged v<version>.
# Without a key the build still works, it just makes no update package.
# First run needs network: npm packages for the Tauri CLI, Rust crates, and Tauri downloads NSIS once.
param(
  [ValidateSet('build', 'check', 'publish')][string]$Action = 'build',
  [string]$DocsiftVersion = 'v0.1.3',
  [switch]$LocalDocsift
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$repo = Split-Path -Parent $PSScriptRoot
$desktop = Join-Path $repo 'desktop'
$dist = Join-Path $repo 'dist'
if ($env:MUTIS_SPACESIFT_INTERNAL -eq '1') {
  if ($Action -eq 'publish') { throw 'SpaceSift internal packages cannot be published' }
  $dist = Join-Path $dist 'internal-spacesift'
}
$out = Join-Path $dist 'MutiS'
$version = (Get-Content (Join-Path $desktop 'tauri.conf.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version

function Invoke-Step([string]$Name, [string]$Dir, [scriptblock]$Action) {
  Write-Host "== $Name"
  Push-Location $Dir
  try { & $Action; if ($LASTEXITCODE -ne 0) { throw "$Name failed (exit $LASTEXITCODE)" } }
  finally { Pop-Location }
}

$releaseRepo = 'HCodi24/AI_Hub'
if ($Action -ne 'build') {
  $installer = "MutiS_${version}_x64-setup.exe"
  $assets = @($installer, "$installer.sig", 'latest.json')
  foreach ($asset in $assets) {
    $file = Get-Item -LiteralPath (Join-Path $dist $asset) -ErrorAction SilentlyContinue
    if (-not $file -or $file.PSIsContainer -or $file.Length -eq 0) { throw "Thiếu tệp hoặc tệp rỗng: $asset" }
    Write-Host "$asset ($($file.Length) byte)"
  }
  $manifest = Get-Content -LiteralPath (Join-Path $dist 'latest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  $platform = $manifest.platforms.'windows-x86_64'
  $signature = (Get-Content -LiteralPath (Join-Path $dist "$installer.sig") -Raw).Trim()
  $url = "https://github.com/$releaseRepo/releases/download/v$version/$installer"
  if ($manifest.version -cne $version -or $platform.url -cne $url -or -not $signature -or $platform.signature -cne $signature) {
    throw "Thông tin cập nhật không khớp với bộ cài v$version."
  }
  if ($manifest.installer_sha256 -and (Get-FileHash -LiteralPath (Join-Path $dist $installer)).Hash -ne $manifest.installer_sha256) {
    throw "Mã SHA-256 của bộ cài v$version không khớp."
  }
  if ($Action -eq 'publish') {
    $sourceCommit = [string]$manifest.source_commit
    if ($sourceCommit -cnotmatch '^[0-9a-f]{40}$') {
      throw 'Hãy commit và push mã nguồn, sau đó build lại để ghi nhận commit của bộ cài.'
    }
    $ghPath = (Get-Command gh.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
    if (-not $ghPath) {
      $ghPath = Join-Path $env:ProgramFiles 'GitHub CLI\gh.exe'
      if (-not (Test-Path -LiteralPath $ghPath -PathType Leaf)) {
        throw 'Không tìm thấy GitHub CLI. Hãy cài GitHub CLI rồi thử đẩy lại.'
      }
    }
    Invoke-Step "Kiểm tra commit trên GitHub" $repo {
      $remoteCommit = & $ghPath api "repos/$releaseRepo/commits/$sourceCommit" --jq '.sha'
      if ($LASTEXITCODE -eq 0 -and $remoteCommit -cne $sourceCommit) { throw 'Không tìm thấy commit của bộ cài trên GitHub.' }
    }
    $assetPaths = $assets | ForEach-Object { Join-Path $dist $_ }
    Invoke-Step "Phát hành v$version lên GitHub" $repo {
      & $ghPath release create "v$version" --repo $releaseRepo --target $sourceCommit --generate-notes @assetPaths
    }
  }
  return
}

$key = Join-Path $env:USERPROFILE '.tauri\mutis-updater.key'
if (-not $env:TAURI_SIGNING_PRIVATE_KEY -and (Test-Path $key)) { $env:TAURI_SIGNING_PRIVATE_KEY = $key }
$signing = [bool]$env:TAURI_SIGNING_PRIVATE_KEY

# Version files and lockfiles are updated by the desktop build itself.
$sourceCommit = ''
$changes = git -C $repo status --porcelain -- . ':(exclude)Cargo.toml' ':(exclude)Cargo.lock' ':(exclude)desktop/Cargo.toml' ':(exclude)desktop/Cargo.lock' ':(exclude)desktop/tauri.conf.json'
if ($LASTEXITCODE -eq 0 -and -not $changes) {
  $sourceCommit = git -C $repo rev-parse HEAD
}

Invoke-Step 'Giao diện (npm run build)' (Join-Path $repo 'web') { npm run build }
# The installer bundles target\release\ai-hub.exe, so the server is always built into the default target folder.
Remove-Item Env:CARGO_TARGET_DIR -ErrorAction SilentlyContinue
$occtBin = Join-Path $repo '.sdk/occt-8.0.2/win64/vc14/bin'
$nativeStep = Test-Path (Join-Path $occtBin 'TKDESTEP.dll')
Invoke-Step 'Server (cargo build --release)' $repo {
  if ($nativeStep) { cargo build --release --features native-step } else { cargo build --release }
}
# docsift (document reader MCP) ships in tools\docsift\ beside the server, fetched from HCodi24/docsift_mcp Releases and cached locally.
# Pass -LocalDocsift to build from a sibling ..\docsift_mcp checkout instead.
$docsiftRepo = 'HCodi24/docsift_mcp'
$docsiftVer = if ($env:MUTIS_DOCSIFT_VERSION) { $env:MUTIS_DOCSIFT_VERSION.Trim() } else { $DocsiftVersion.Trim() }
if ($docsiftVer -and $docsiftVer -ne 'latest' -and -not $docsiftVer.StartsWith('v')) { $docsiftVer = "v$docsiftVer" }
if ($LocalDocsift) {
  $docsift = if ($env:MUTIS_DOCSIFT) { $env:MUTIS_DOCSIFT } else { Join-Path (Split-Path -Parent $repo) 'docsift_mcp' }
  $pdfium = Join-Path $docsift 'target\release\pdfium.dll'
  foreach ($need in @((Join-Path $docsift 'Cargo.toml'), $pdfium)) {
    if (-not (Test-Path $need)) { throw "Thiếu $need (đặt MUTIS_DOCSIFT trỏ tới thư mục docsift_mcp)" }
  }
  # Own target folder: a running AI keeps docsift\target\release\docsift.exe open, and Windows cannot replace it.
  $docsiftOut = Join-Path $docsift 'target\bundle'
  $oldFlags = $env:RUSTFLAGS
  $env:RUSTFLAGS = '-C target-feature=+crt-static'
  try { Invoke-Step 'docsift (local cargo build --release)' $docsift { cargo build --release --target-dir $docsiftOut } }
  finally { $env:RUSTFLAGS = $oldFlags }
  $docsiftExe = Join-Path $docsiftOut 'release\docsift.exe'
  $docsiftPdfium = $pdfium
} else {
  if (-not $docsiftVer -or $docsiftVer -eq 'latest') {
    Write-Host "== Kiểm tra bản phát hành mới nhất của $docsiftRepo"
    $rel = Invoke-RestMethod -Uri "https://api.github.com/repos/$docsiftRepo/releases/latest" -Headers @{ 'User-Agent' = 'mutis-build'; 'Accept' = 'application/vnd.github+json' }
    $docsiftVer = [string]$rel.tag_name
    if (-not $docsiftVer) { throw "Không đọc được tag bản phát hành mới nhất của $docsiftRepo." }
  }
  $docsiftCache = Join-Path $repo "target\vendor\docsift\$docsiftVer"
  $docsiftExe = Join-Path $docsiftCache 'docsift.exe'
  $docsiftPdfium = Join-Path $docsiftCache 'pdfium.dll'
  if (-not ((Test-Path -LiteralPath $docsiftExe -PathType Leaf) -and (Test-Path -LiteralPath $docsiftPdfium -PathType Leaf))) {
    $assetName = "docsift-$docsiftVer-windows-x64.zip"
    $assetUrl = "https://github.com/$docsiftRepo/releases/download/$docsiftVer/$assetName"
    $tmpRoot = Join-Path $env:TEMP ("mutis-docsift-" + [guid]::NewGuid().ToString('N'))
    $tmpZip = Join-Path $tmpRoot $assetName
    $tmpStage = Join-Path $tmpRoot 'extract'
    New-Item -ItemType Directory -Force $tmpStage | Out-Null
    try {
      Write-Host "== Tải docsift $docsiftVer ($assetName)"
      Invoke-WebRequest -Uri $assetUrl -OutFile $tmpZip -Headers @{ 'User-Agent' = 'mutis-build' } -UseBasicParsing
      Expand-Archive -LiteralPath $tmpZip -DestinationPath $tmpStage -Force
      $foundExe = Get-ChildItem -Path $tmpStage -Filter 'docsift.exe' -File -Recurse | Select-Object -First 1
      $foundPdfium = Get-ChildItem -Path $tmpStage -Filter 'pdfium.dll' -File -Recurse | Select-Object -First 1
      if (-not $foundExe -or -not $foundPdfium) {
        throw "Gói $assetName thiếu docsift.exe hoặc pdfium.dll."
      }
      New-Item -ItemType Directory -Force $docsiftCache | Out-Null
      Copy-Item -LiteralPath $foundExe.FullName -Destination $docsiftExe -Force
      Copy-Item -LiteralPath $foundPdfium.FullName -Destination $docsiftPdfium -Force
    } finally {
      Remove-Item -LiteralPath $tmpRoot -Recurse -Force -ErrorAction SilentlyContinue
    }
  } else {
    Write-Host "== docsift $docsiftVer (dùng bản cache sẵn)"
  }
}
$docsiftReleaseDir = Join-Path $repo 'target\release\tools\docsift'
New-Item -ItemType Directory -Force $docsiftReleaseDir | Out-Null
$extras = @($docsiftExe, $docsiftPdfium)
Copy-Item $extras $docsiftReleaseDir -Force
if (-not (Test-Path (Join-Path $desktop 'node_modules\@tauri-apps\cli'))) {
  Invoke-Step 'Tauri CLI (npm install)' $desktop { npm install --no-audit --no-fund }
}
$tauriArgs = @('tauri', 'build')
$resources = @{}
if ($env:MUTIS_SPACESIFT_INTERNAL -eq '1') {
  $spec = Get-Content (Join-Path $repo 'scripts\spacesift.json') -Raw | ConvertFrom-Json
  $spaceName = "spacesift-$($spec.version)-windows-x64.zip"
  $package = Join-Path $repo "target\spacesift\$spaceName"
  if (!(Test-Path -LiteralPath $package -PathType Leaf)) { throw 'Run python scripts/package-spacesift.py first' }
  $resources["../target/spacesift/$spaceName"] = "tools/spacesift/$spaceName"
  $resources["../target/spacesift/$spaceName.sha256"] = "tools/spacesift/$spaceName.sha256"
}
if ($nativeStep) {
  $runtime = Get-ChildItem -LiteralPath $occtBin -File
  foreach ($file in $runtime) { $resources["../.sdk/occt-8.0.2/win64/vc14/bin/$($file.Name)"] = $file.Name }
}
if ($resources.Count) {
  $config = Join-Path $repo 'target/occt-bundle.json'
  @{bundle=@{resources=$resources}} | ConvertTo-Json -Depth 5 | Set-Content $config -Encoding ASCII
  $tauriArgs += @('--config', $config)
}
if (-not $signing) { Write-Warning 'Không có khoá ký cập nhật: bỏ qua gói cập nhật.'; $off = Join-Path $env:TEMP 'mutis-no-updater.json'; Set-Content $off '{"bundle":{"createUpdaterArtifacts":false}}' -Encoding ASCII; $tauriArgs += @('--config', $off) }
Invoke-Step 'Cửa sổ desktop + bộ cài (tauri build)' $desktop { npx @tauriArgs }

$server = Join-Path $repo 'target\release\ai-hub.exe'
$window = Join-Path $desktop 'target\release\MutiS.exe'
$setup = Get-ChildItem (Join-Path $desktop 'target\release\bundle\nsis') -Filter "*_${version}_*-setup.exe" |
  Sort-Object LastWriteTime -Descending | Select-Object -First 1
foreach ($file in @($server, $window)) { if (-not (Test-Path $file)) { throw "Missing build output: $file" } }
if (-not $setup) { throw 'Missing installer in desktop\target\release\bundle\nsis' }
New-Item -ItemType Directory -Force $out | Out-Null
Copy-Item $server (Join-Path $out 'ai-hub.exe') -Force
Copy-Item $window (Join-Path $out 'MutiS.exe') -Force
if ($nativeStep) { foreach ($file in $runtime) { Copy-Item -LiteralPath $file.FullName -Destination $out -Force } }
$outDocsift = Join-Path $out 'tools\docsift'
New-Item -ItemType Directory -Force $outDocsift | Out-Null
Copy-Item $extras $outDocsift -Force
if ($env:MUTIS_SPACESIFT_INTERNAL -eq '1') {
  $spaceOut = Join-Path $out 'tools\spacesift'
  New-Item -ItemType Directory -Force $spaceOut | Out-Null
  Copy-Item -LiteralPath $package, "$package.sha256" -Destination $spaceOut -Force
}
Remove-Item (Join-Path $out 'docsift.exe'), (Join-Path $out 'pdfium.dll') -Force -ErrorAction SilentlyContinue
Copy-Item $setup.FullName (Join-Path $dist $setup.Name) -Force
$sig = "$($setup.FullName).sig"
if ($signing -and (Test-Path $sig)) {
  $latest = [ordered]@{
    version = $version
    source_commit = [string]$sourceCommit
    installer_sha256 = (Get-FileHash -LiteralPath $setup.FullName).Hash
    notes = [string]$env:MUTIS_RELEASE_NOTES
    pub_date = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
    platforms = @{ 'windows-x86_64' = [ordered]@{
      signature = (Get-Content $sig -Raw).Trim()
      url = "https://github.com/HCodi24/AI_Hub/releases/download/v$version/$([uri]::EscapeDataString($setup.Name))"
    } }
  }
  [IO.File]::WriteAllText((Join-Path $dist 'latest.json'), ($latest | ConvertTo-Json -Depth 5), [Text.UTF8Encoding]::new($false))
  Copy-Item $sig (Join-Path $dist "$($setup.Name).sig") -Force
  Write-Host "Gói cập nhật: $dist\latest.json + $($setup.Name).sig (tải cả ba lên Release v$version)"
}
Write-Host "Xong: $dist"
Get-ChildItem $out -File | ForEach-Object { '{0,-32} {1,8:N1} MB' -f $_.Name, ($_.Length / 1MB) }
Get-ChildItem $outDocsift -File | ForEach-Object { '{0,-32} {1,8:N1} MB' -f ("tools\docsift\$($_.Name)"), ($_.Length / 1MB) }
Get-Item (Join-Path $dist $setup.Name) | ForEach-Object { '{0,-32} {1,8:N1} MB' -f $_.Name, ($_.Length / 1MB) }
