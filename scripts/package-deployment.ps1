param([string]$ReleaseName = ('flag-release-' + (Get-Date -Format 'yyyyMMdd-HHmmss')))

$ErrorActionPreference = 'Stop'
if ($ReleaseName -notmatch '^flag-release-[a-zA-Z0-9_-]+$') {
    throw 'Use a release name beginning with flag-release- and containing letters, digits, hyphens or underscores.'
}

$projectRoot = (Resolve-Path (Split-Path -Parent $PSScriptRoot)).Path
$repository = & git -C $projectRoot rev-parse --show-toplevel
if ($LASTEXITCODE -ne 0 -or (Resolve-Path -LiteralPath $repository).Path -ne $projectRoot) {
    throw 'Run this script inside the checked-out public repository.'
}
$outputRoot = Join-Path $projectRoot 'deployment-packages'
$archive = Join-Path $outputRoot "$ReleaseName.tar.gz"
if ((Test-Path -LiteralPath $archive) -or (Test-Path -LiteralPath "$archive.sha256")) {
    throw 'A package already exists with this name.'
}
New-Item -ItemType Directory -Force -Path $outputRoot | Out-Null
& git -C $projectRoot archive --format=tar.gz "--prefix=$ReleaseName/" "--output=$archive" HEAD
if ($LASTEXITCODE -ne 0) { throw 'Unable to archive the current commit.' }

$checksum = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant()
[IO.File]::WriteAllText("$archive.sha256", "$checksum  $ReleaseName.tar.gz`n", [Text.UTF8Encoding]::new($false))
Write-Output "Archive: $archive"
Write-Output "Checksum: $archive.sha256"
