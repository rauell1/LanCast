# Downloads the Gradle version pinned in gradle-wrapper.properties, verifies its SHA-256, and runs it.
$ErrorActionPreference = 'Stop'
$props = Join-Path $PSScriptRoot 'gradle-wrapper.properties'
$values = @{}
foreach ($line in Get-Content $props) { if ($line -match '^([^#=]+)=(.*)$') { $values[$Matches[1]] = $Matches[2] } }
$url = $values['distributionUrl'] -replace '\\:', ':'
$expected = $values['distributionSha256Sum']
$name = [System.IO.Path]::GetFileNameWithoutExtension($url)
$version = $name -replace '^gradle-', '' -replace '-bin$', ''
$userHome = if ($env:GRADLE_USER_HOME) { $env:GRADLE_USER_HOME } else { Join-Path $HOME '.gradle' }
$distHome = Join-Path (Join-Path $userHome 'lancast-dists') $name
$gradle = Join-Path $distHome "gradle-$version\bin\gradle.bat"
if (-not (Test-Path $gradle)) {
  New-Item -ItemType Directory -Force -Path $distHome | Out-Null
  $zip = Join-Path $distHome 'download.zip'
  Write-Host "Downloading Gradle $version from $url"
  Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing
  $actual = (Get-FileHash -Algorithm SHA256 -Path $zip).Hash.ToLowerInvariant()
  if ($actual -ne $expected) { Remove-Item $zip; throw "Checksum mismatch for $url (expected $expected, got $actual)" }
  Expand-Archive -Path $zip -DestinationPath $distHome -Force
  Remove-Item $zip
}
& $gradle @args
exit $LASTEXITCODE
