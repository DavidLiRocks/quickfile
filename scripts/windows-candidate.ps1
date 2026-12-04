$ErrorActionPreference = 'Stop'
$preflight = $env:QUICKFILE_PREFLIGHT
$acceptance = $env:QUICKFILE_ACCEPTANCE_BUILD
$env:QUICKFILE_PREFLIGHT = $null
$env:QUICKFILE_ACCEPTANCE_BUILD = $null

Push-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
try {
    $commit = git rev-parse HEAD
    if ($LASTEXITCODE -ne 0 -or (git status --porcelain)) {
        throw 'Commit the candidate source before building its receipt.'
    }
    $tree = git rev-parse 'HEAD^{tree}'
    $target = 'x86_64-pc-windows-msvc'
    $config = Get-Content -Raw src-tauri/tauri.conf.json | ConvertFrom-Json
    $windows = Get-Content -Raw src-tauri/tauri.windows.conf.json | ConvertFrom-Json
    $metadata = cargo metadata --locked --no-deps --format-version 1 --manifest-path src-tauri/Cargo.toml
    if ($LASTEXITCODE -ne 0) { throw 'Could not locate the Cargo target directory.' }
    $releaseDir = Join-Path ($metadata | ConvertFrom-Json).target_directory "$target/release"
    $filename = "$($config.productName)_$($config.version)_x64-setup.exe"

    npm.cmd run tauri -- build --target $target --bundles nsis --ci -- --locked
    if ($LASTEXITCODE -ne 0) { throw 'Windows installer build failed.' }
    npm.cmd run assets:verify
    if ($LASTEXITCODE -ne 0) { throw 'Offline asset verification failed.' }
    if ((git rev-parse HEAD) -ne $commit -or (git status --porcelain)) {
        throw 'Candidate source changed during the build.'
    }

    $installer = Get-Item -LiteralPath (Join-Path $releaseDir "bundle/nsis/$filename")
    $exe = Get-Item -LiteralPath (Join-Path $releaseDir "$($windows.mainBinaryName).exe")
    $sha = (Get-FileHash -LiteralPath $installer.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    $out = Join-Path 'artifacts/windows' "$($commit.Substring(0, 12))-$($sha.Substring(0, 12))"
    New-Item -ItemType Directory -Force -Path $out | Out-Null
    Copy-Item -LiteralPath $installer.FullName -Destination $out
    Set-Content -LiteralPath "$out/$filename.sha256" -Value "$sha  $filename" -Encoding ascii

    $locks = [ordered]@{}
    foreach ($file in @('package-lock.json', 'src-tauri/Cargo.lock')) {
        $locks[$file] = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
    }
    $receipt = [ordered]@{
        version = $config.version
        identifier = $config.identifier
        source = @{ commit = $commit; tree = $tree; lockfilesSha256 = $locks }
        target = $target
        features = @('custom-protocol')
        toolchain = @{ node = (node --version); npm = (npm.cmd --version); rustc = (rustc --version) }
        buildCommand = "npm run tauri -- build --target $target --bundles nsis --ci -- --locked"
        installer = @{
            filename = $filename
            bytes = $installer.Length
            sha256 = $sha
            authenticode = (Get-AuthenticodeSignature -LiteralPath $installer.FullName).Status.ToString()
        }
        application = @{
            filename = $exe.Name
            bytes = $exe.Length
            sha256 = (Get-FileHash -LiteralPath $exe.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
            authenticode = (Get-AuthenticodeSignature -LiteralPath $exe.FullName).Status.ToString()
        }
    }
    $receipt | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath "$out/build-receipt.json" -Encoding utf8
    Get-Item -LiteralPath "$out/$filename", "$out/$filename.sha256", "$out/build-receipt.json" |
        Select-Object -ExpandProperty FullName
} finally {
    $env:QUICKFILE_PREFLIGHT = $preflight
    $env:QUICKFILE_ACCEPTANCE_BUILD = $acceptance
    Pop-Location
}
