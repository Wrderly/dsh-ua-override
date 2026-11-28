<#
.SYNOPSIS
    Install ua-override into a local DSH profile by link.

.DESCRIPTION
    Copies this repository into <dsh>/plugins/dsh-ua-override, links it into the
    profile's node_modules, registers it as a profile bundle, and appends a
    config row (id `ua-override`) to the profile's cordis.patch.yml.

    Re-running the script is safe: an existing installation is replaced.

.PARAMETER Profile
    Path to the DSH profile directory. Defaults to ~/.dsh/profiles/desktop.

.PARAMETER PluginsRoot
    Where plugin copies live. Defaults to the `plugins` directory that sits
    beside the profile's parent (`~/.dsh/plugins` for the default profile).

.PARAMETER Source
    Path to this repository. Defaults to the parent of the script directory.

.PARAMETER Force
    Replace the installed plugin directory even if it is not a junction.
#>
[CmdletBinding()]
param(
    [string]$Profile = (Join-Path $HOME '.dsh\profiles\desktop'),
    [string]$PluginsRoot = '',
    [string]$Source = (Split-Path -Parent $PSScriptRoot),
    [switch]$Force
)

$ErrorActionPreference = 'Stop'

$Package = 'dsh-ua-override'
$Id = 'ua-override'
$Timestamp = Get-Date -Format 'yyyyMMdd-HHmmss'

function Write-Step([string]$Message) {
    Write-Host "==> $Message" -ForegroundColor Cyan
}

if (-not (Test-Path -LiteralPath (Join-Path $Source 'package.json'))) {
    throw "Source does not look like the ua-override repository: $Source"
}
if (-not (Test-Path -LiteralPath (Join-Path $Source 'lib\index.js'))) {
    throw "Source is missing lib\index.js: $Source"
}
if (-not (Test-Path -LiteralPath $Profile)) {
    throw "DSH profile not found: $Profile (pass -Profile <path>)"
}

$Profile = (Resolve-Path -LiteralPath $Profile).Path
if (-not $PluginsRoot) {
    # <dsh>/profiles/<name> -> <dsh>/plugins
    $dshHome = Split-Path -Parent (Split-Path -Parent $Profile)
    $PluginsRoot = Join-Path $dshHome 'plugins'
}
$Target = Join-Path $PluginsRoot $Package
$ProfileModules = Join-Path $Profile 'node_modules'
$PeerLink = Join-Path $ProfileModules $Package

Write-Step "Installing $Package"
Write-Host "    source : $Source"
Write-Host "    target : $Target"
Write-Host "    profile: $Profile"

New-Item -ItemType Directory -Force -Path $PluginsRoot | Out-Null

if (Test-Path -LiteralPath $Target) {
    $item = Get-Item -LiteralPath $Target -Force
    if ($item.LinkType) {
        # Delete the link only: Remove-Item -Recurse would follow it into the host copy.
        $item.Delete()
        Write-Host "    removed existing link"
    }
    elseif ($Force) {
        Remove-Item -LiteralPath $Target -Recurse -Force
        Write-Host "    removed existing directory (-Force)"
    }
    else {
        throw "$Target already exists and is not a link; re-run with -Force to replace it"
    }
}

New-Item -ItemType Directory -Force -Path $Target | Out-Null
foreach ($entry in @('lib', 'package.json', 'cordis.patch.yml', 'README.md', 'LICENSE', 'CHANGELOG.md')) {
    $from = Join-Path $Source $entry
    if (Test-Path -LiteralPath $from) {
        Copy-Item -LiteralPath $from -Destination $Target -Recurse -Force
    }
}

Write-Step "Linking into the profile"
New-Item -ItemType Directory -Force -Path $ProfileModules | Out-Null
if (Test-Path -LiteralPath $PeerLink) {
    $existing = Get-Item -LiteralPath $PeerLink -Force
    if ($existing.LinkType) { $existing.Delete() }
    else { Remove-Item -LiteralPath $PeerLink -Recurse -Force }
}
New-Item -ItemType Junction -Path $PeerLink -Target $Target | Out-Null

# DSH does not remap bare `@deepseek-ai/*` specifiers for link-installed plugins,
# so the plugin needs its own resolvable copy of schemastery. A junction to the
# profile's copy keeps it the same module instance (and therefore the same
# volatileness checks) as the host.
$PeerDep = Join-Path $Profile 'node_modules\@deepseek-ai\schemastery'
if (Test-Path -LiteralPath $PeerDep) {
    $real = (Get-Item -LiteralPath $PeerDep -Force).Target
    if (-not $real) { $real = (Resolve-Path -LiteralPath $PeerDep).Path }
    $pluginDep = Join-Path $Target 'node_modules\@deepseek-ai'
    New-Item -ItemType Directory -Force -Path $pluginDep | Out-Null
    $pluginDepLink = Join-Path $pluginDep 'schemastery'
    if (Test-Path -LiteralPath $pluginDepLink) {
        $old = Get-Item -LiteralPath $pluginDepLink -Force
        if ($old.LinkType) { $old.Delete() } else { Remove-Item -LiteralPath $pluginDepLink -Recurse -Force }
    }
    New-Item -ItemType Junction -Path $pluginDepLink -Target $real | Out-Null
    Write-Host "    linked @deepseek-ai/schemastery -> $real"
}
else {
    Write-Warning "No @deepseek-ai/schemastery at $PeerDep; run 'npm install' inside $Target if loading fails with ERR_MODULE_NOT_FOUND"
}

Write-Step "Registering the bundle in profile/package.json"
$profileJsonPath = Join-Path $Profile 'package.json'
Copy-Item -LiteralPath $profileJsonPath -Destination "$profileJsonPath.bak-$Package-$Timestamp" -Force
$profileJson = Get-Content -LiteralPath $profileJsonPath -Raw | ConvertFrom-Json -AsHashtable

if (-not $profileJson.ContainsKey('dependencies')) { $profileJson['dependencies'] = @{} }
$profileJson['dependencies'][$Package] = "link:$($Target -replace '\\', '/')"

if (-not $profileJson.ContainsKey('dsh')) { $profileJson['dsh'] = @{} }
if (-not $profileJson['dsh'].ContainsKey('profile')) { $profileJson['dsh']['profile'] = @{} }
if (-not $profileJson['dsh']['profile'].ContainsKey('bundles')) { $profileJson['dsh']['profile']['bundles'] = @() }
$bundles = @($profileJson['dsh']['profile']['bundles'])
if ($bundles -notcontains $Package) { $bundles += $Package }
$profileJson['dsh']['profile']['bundles'] = $bundles

$profileJson | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $profileJsonPath -Encoding utf8
Write-Host "    dependencies.$Package = link:$($Target -replace '\\', '/')"

Write-Step "Adding the config row to cordis.patch.yml"
$patchPath = Join-Path $Profile 'cordis.patch.yml'
if (Test-Path -LiteralPath $patchPath) {
    $patch = Get-Content -LiteralPath $patchPath -Raw
    if ($patch -match "(?m)^\s*-?\s*id:\s*$([regex]::Escape($Id))\s*$") {
        Write-Host "    an entry for $Id already exists; left untouched"
    }
    else {
        Copy-Item -LiteralPath $patchPath -Destination "$patchPath.bak-$Package-$Timestamp" -Force
        $block = @"

# ua-override: override these values from the plugin's settings page instead.
- id: $Id
  config:
    enabled: true
    userAgent: 'claude-code/2.0.0'
    matchUserAgent: 'deepseek[\s_-]*harness'
    rewriteAll: false
    headerPolicy: strip
    stripUnmapped: true
    verbose: false
"@
        Add-Content -LiteralPath $patchPath -Value $block -Encoding utf8
        Write-Host "    appended an entry to $patchPath"
    }
}
else {
    Write-Warning "No cordis.patch.yml in $Profile; add the '$Id' row manually"
}

Write-Step "Done"
Write-Host @"
Restart DSH (or reload the profile) and open Settings -> Plugins -> $Package.
The default configuration rewrites harness requests to 'claude-code/2.0.0'
and strips the x-deepseek-harness-* attribution headers.
"@ -ForegroundColor Green

