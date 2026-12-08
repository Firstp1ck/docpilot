param(
    [ValidateSet('codex', 'claude', 'agy', 'pi', 'webview2')]
    [string] $Component,
    [string] $InstallerPath
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Write-SetupStatus([string] $Message) {
    [Console]::WriteLine($Message)
}

function Initialize-ProcessRunner {
    if (-not ('DocPilot.Setup.ProcessRunner' -as [type])) {
        Add-Type -Path (Join-Path $PSScriptRoot 'ProcessRunner.cs')
    }
}

function Invoke-HiddenProcess([string] $Executable, [string[]] $Arguments, [string] $Directory, [int] $TimeoutSeconds = 600) {
    Initialize-ProcessRunner
    $exitCode = [DocPilot.Setup.ProcessRunner]::Run($Executable, $Arguments, $Directory, $TimeoutSeconds)
    if ($exitCode -notin @(0, 1641, 3010)) {
        throw "Installer failed with exit code $exitCode`: $Executable"
    }
    if ($exitCode -in @(1641, 3010)) { Write-SetupStatus 'Windows reports that a restart is required.' }
}

function Update-SetupPath {
    $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
    $user = [Environment]::GetEnvironmentVariable('Path', 'User')
    $env:Path = [Environment]::ExpandEnvironmentVariables("$machine;$user;$env:Path")
}

function Find-SetupExecutable([string] $Name) {
    Update-SetupPath
    $paths = @(
        (Join-Path $env:USERPROFILE ".local\bin\$Name.exe"),
        (Join-Path $env:LOCALAPPDATA "agy\bin\$Name.exe"),
        (Join-Path $env:LOCALAPPDATA "Microsoft\WinGet\Links\$Name.exe"),
        (Join-Path $env:LOCALAPPDATA "Microsoft\WindowsApps\$Name.exe"),
        (Join-Path $env:LOCALAPPDATA "Programs\ClaudeCode\$Name.exe"),
        (Join-Path $env:LOCALAPPDATA "Programs\OpenAI\Codex\bin\$Name.exe"),
        # Pi ships .cmd launchers: a managed one by default, or npm's shim.
        (Join-Path $env:USERPROFILE ".pi\agent\bin\$Name.cmd"),
        (Join-Path $env:APPDATA "npm\$Name.cmd")
    )
    # npm's shim sits in whatever prefix npm uses, such as a portable Node folder on PATH.
    foreach ($candidate in @("$Name.exe", "$Name.cmd")) {
        $command = Get-Command $candidate -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($command) { $paths += $command.Source }
    }
    # NSIS and this helper are x86 processes. Use registry API redirection-aware
    # AppX discovery rather than assuming WinGet's versioned package directory.
    if ($Name -eq 'winget') {
        $package = Get-AppxPackage -Name Microsoft.DesktopAppInstaller -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($package -and $package.InstallLocation) { $paths += Join-Path $package.InstallLocation 'winget.exe' }
    }
    foreach ($path in $paths) {
        if ([IO.Path]::IsPathRooted($path) -and (Test-Path -LiteralPath $path -PathType Leaf)) { return $path }
    }
    return $null
}

function Find-SetupNode {
    Update-SetupPath
    $command = Get-Command 'node.exe' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($command) { return $command.Source }
    $standalone = Join-Path $env:LOCALAPPDATA 'pi-node\current\node.exe'
    if (Test-Path -LiteralPath $standalone -PathType Leaf) { return $standalone }
    return $null
}

function Get-SetupDownload([string] $Url, [string] $Destination) {
    if (-not $Url.StartsWith('https://', [StringComparison]::OrdinalIgnoreCase)) { throw 'Setup downloads require HTTPS.' }
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    Write-SetupStatus "Downloading $(Split-Path $Destination -Leaf)..."
    Invoke-WebRequest -Uri $Url -OutFile $Destination -UseBasicParsing -TimeoutSec 180 -MaximumRedirection 5
    if ((Get-Item -LiteralPath $Destination).Length -eq 0) { throw "Downloaded file is empty: $Url" }
}

function Install-SetupWinGet([string] $Stage) {
    $winget = Find-SetupExecutable 'winget'
    if ($winget) {
        Invoke-HiddenProcess $winget @('--version') $Stage 30
        return $winget
    }
    Write-SetupStatus 'WinGet is missing. Installing Microsoft App Installer and its prerequisites...'
    $metadata = Join-Path $Stage 'winget-release.json'
    Get-SetupDownload 'https://api.github.com/repos/microsoft/winget-cli/releases/latest' $metadata
    $release = Get-Content -LiteralPath $metadata -Raw | ConvertFrom-Json
    foreach ($name in @('DesktopAppInstaller_Dependencies.zip', 'Microsoft.DesktopAppInstaller_8wekyb3d8bbwe.msixbundle')) {
        $asset = @($release.assets | Where-Object name -EQ $name)
        if ($asset.Count -ne 1) { throw "Microsoft's WinGet release does not include $name." }
        $url = [string]$asset[0].browser_download_url
        if (-not $url.StartsWith('https://github.com/microsoft/winget-cli/releases/download/', [StringComparison]::Ordinal)) {
            throw 'Unexpected Microsoft App Installer download URL.'
        }
        Get-SetupDownload $url (Join-Path $Stage $name)
    }
    $dependencies = Join-Path $Stage 'app-installer-dependencies'
    Expand-Archive -LiteralPath (Join-Path $Stage 'DesktopAppInstaller_Dependencies.zip') -DestinationPath $dependencies
    $packages = @(Get-ChildItem -LiteralPath $dependencies -Recurse -File | Where-Object {
        $_.Extension -in @('.appx', '.msix') -and $_.FullName -match '[\\/](x64|neutral)[\\/]'
    } | Select-Object -ExpandProperty FullName)
    if (-not $packages.Count) { throw 'Microsoft App Installer x64 dependencies are missing.' }
    # Windows verifies package signatures, trust and dependencies during registration.
    Add-AppxPackage -Path (Join-Path $Stage 'Microsoft.DesktopAppInstaller_8wekyb3d8bbwe.msixbundle') -DependencyPath $packages -ErrorAction Stop
    $winget = Find-SetupExecutable 'winget'
    if (-not $winget) { throw 'Microsoft App Installer finished, but WinGet could not be found. Retry setup after signing out and back in.' }
    Invoke-HiddenProcess $winget @('--version') $Stage 30
    return $winget
}

function Test-SetupWebView {
    $id = '{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
    foreach ($key in @(
        "HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\$id",
        "HKLM:\SOFTWARE\Microsoft\EdgeUpdate\Clients\$id",
        "HKCU:\SOFTWARE\Microsoft\EdgeUpdate\Clients\$id"
    )) {
        $value = Get-ItemProperty -LiteralPath $key -Name pv -ErrorAction SilentlyContinue
        if ($value -and $value.pv -and $value.pv -ne '0.0.0.0') { return $true }
    }
    return $false
}

function Invoke-SetupComponent([string] $Name, [string] $Stage, [string] $RuntimeInstaller) {
    if ($Name -eq 'webview2') {
        if (Test-SetupWebView) { Write-SetupStatus 'WebView2 is already installed.'; return }
        if (-not (Test-Path -LiteralPath $RuntimeInstaller -PathType Leaf)) { throw 'The bundled WebView2 installer is missing.' }
        Invoke-HiddenProcess $RuntimeInstaller @('/silent', '/install') $Stage 600
        if (-not (Test-SetupWebView)) { throw 'WebView2 installation finished but the runtime was not registered. Restart Windows if requested, then retry setup.' }
        Write-SetupStatus 'Verified WebView2 runtime.'
        return
    }
    $existing = Find-SetupExecutable $Name
    if ($existing) {
        Write-SetupStatus "$Name is already installed. Checking its version..."
        Invoke-HiddenProcess $existing @('--version') $Stage 30
        return
    }
    if ($Name -eq 'claude') {
        $winget = Install-SetupWinGet $Stage
        Write-SetupStatus 'Installing Claude Code...'
        Invoke-HiddenProcess $winget @('install', '--exact', '--id', 'Anthropic.ClaudeCode', '--source', 'winget', '--scope', 'user', '--silent', '--disable-interactivity', '--accept-package-agreements', '--accept-source-agreements') $Stage 600
    } else {
        # Pi's installer only offers to add Node.js when a terminal can answer its prompt.
        if ($Name -eq 'pi' -and -not (Find-SetupNode)) {
            throw 'Pi needs Node.js 22.19 or newer, which setup cannot install without a terminal. Install Node.js, then retry.'
        }
        $urls = @{ codex = 'https://chatgpt.com/codex/install.ps1'; agy = 'https://antigravity.google/cli/install.ps1'; pi = 'https://pi.dev/install.ps1' }
        if (-not $urls.ContainsKey($Name)) { throw "Unknown optional component: $Name" }
        $script = Join-Path $Stage "$Name-installer.ps1"
        Get-SetupDownload $urls[$Name] $script
        if ((Get-Item -LiteralPath $script).Length -gt 2MB) { throw 'Vendor installer script exceeds the 2 MiB limit.' }
        Write-SetupStatus "Installing $Name..."
        $powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
        Invoke-HiddenProcess $powershell @('-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', $script) $Stage 600
    }
    $installed = Find-SetupExecutable $Name
    if (-not $installed) { throw "$Name installer finished but its executable could not be found. Retry setup." }
    Invoke-HiddenProcess $installed @('--version') $Stage 30
    Write-SetupStatus "Verified $Name. Sign in from DocPilot after setup."
}

# Dot-sourcing loads the same functions for behavioral tests without installing.
if ($MyInvocation.InvocationName -ne '.') {
    $stage = $null
    try {
        if (-not $Component) { throw 'A setup component must be specified.' }
        $stage = Join-Path $env:LOCALAPPDATA ('DocPilot\Setup\' + [Guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $stage -Force | Out-Null
        Invoke-SetupComponent $Component $stage $InstallerPath
        exit 0
    } catch {
        Write-SetupStatus "FAILED: $($_.Exception.Message)"
        exit 1
    } finally {
        if ($stage -and (Test-Path -LiteralPath $stage)) { Remove-Item -LiteralPath $stage -Recurse -Force }
    }
}
