param(
  [string]$OutputDirectory = ""
)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
if (-not $OutputDirectory) {
  $OutputDirectory = Join-Path $projectRoot 'backups'
}

$resolvedProject = [System.IO.Path]::GetFullPath($projectRoot)
$resolvedOutput = [System.IO.Path]::GetFullPath($OutputDirectory)
New-Item -ItemType Directory -Force -Path $resolvedOutput | Out-Null

$timestamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
$target = Join-Path $resolvedOutput "flag-guard-$timestamp.sql"
$temporary = Join-Path $resolvedOutput ('.backup-' + [Guid]::NewGuid().ToString('N') + '.tmp')

$startInfo = [System.Diagnostics.ProcessStartInfo]::new()
$startInfo.FileName = 'docker'
$startInfo.Arguments = 'compose exec -T db sh -s'
$startInfo.WorkingDirectory = $resolvedProject
$startInfo.UseShellExecute = $false
$startInfo.RedirectStandardOutput = $true
$startInfo.RedirectStandardError = $true
$startInfo.RedirectStandardInput = $true
$startInfo.CreateNoWindow = $true

$process = [System.Diagnostics.Process]::new()
$process.StartInfo = $startInfo
try {
  if (-not $process.Start()) {
    throw 'Unable to start the Docker database backup process.'
  }
  $stderr = $process.StandardError.ReadToEndAsync()
  # Expand database settings inside the container. Send LF for its POSIX shell.
  $command = 'exec pg_dump --no-owner --no-privileges -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
  $process.StandardInput.Write($command + "`n")
  $process.StandardInput.Close()
  $file = [IO.File]::Open($temporary, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
  try {
    $process.StandardOutput.BaseStream.CopyTo($file)
  } finally {
    $file.Dispose()
  }
  $process.WaitForExit()
  $diagnostics = $stderr.GetAwaiter().GetResult()
  if ($process.ExitCode -ne 0) {
    if ($diagnostics.Length -gt 2048) {
      $diagnostics = $diagnostics.Substring($diagnostics.Length - 2048)
    }
    throw "Database backup failed: $diagnostics"
  }
  [IO.File]::Move($temporary, $target)
} finally {
  $process.Dispose()
  if ([IO.File]::Exists($temporary)) {
    [IO.File]::Delete($temporary)
  }
}

Write-Host "Database backup saved: $target"
