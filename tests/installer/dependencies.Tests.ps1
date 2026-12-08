param([string] $Scratch)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
. "$PSScriptRoot/../../apps/desktop/src-tauri/windows/dependencies.ps1"
if (-not $Scratch) { throw 'Pass a disposable -Scratch directory.' }
New-Item -ItemType Directory -Path $Scratch -Force | Out-Null

function Assert($Condition, [string] $Message) {
    if (-not $Condition) { throw $Message }
}
function Expect-Failure([scriptblock] $Action, [string] $Expected) {
    $message = $null
    try { & $Action } catch { $message = $_.Exception.Message }
    Assert ($message -and $message.Contains($Expected)) "Expected failure containing '$Expected', got '$message'."
}
function Case([string] $Name, [scriptblock] $Action) {
    & $Action
    Write-Host "PASS: $Name"
}

Case 'Existing CLI is verified without downloading or installing anything' {
    function Find-SetupExecutable { return '/existing/claude.exe' }
    function Get-SetupDownload { throw 'Unexpected download' }
    function Install-SetupWinGet { throw 'Unexpected WinGet installation' }
    function Invoke-HiddenProcess($Executable, $Arguments, $Directory, $TimeoutSeconds) {
        Assert ($Executable -eq '/existing/claude.exe') 'Wrong existing CLI'
        Assert ($Arguments.Count -eq 1 -and $Arguments[0] -eq '--version') 'Missing version verification'
        Assert ($TimeoutSeconds -eq 30) 'Version check is not bounded'
    }
    Invoke-SetupComponent 'claude' $Scratch ''
}

Case 'An npm shim outside the default npm prefix counts as installed' {
    $prefix = Join-Path $Scratch 'portable-node'
    New-Item -ItemType Directory -Path $prefix -Force | Out-Null
    $shim = Join-Path $prefix 'docpilot-fixture-cli.cmd'
    Set-Content -LiteralPath $shim -Value '@echo off'
    $savedPath = $env:Path
    try {
        $env:Path = "$prefix;$env:Path"
        Assert ((Find-SetupExecutable 'docpilot-fixture-cli') -eq $shim) 'npm shim on PATH was not found'
    } finally {
        $env:Path = $savedPath
    }
}

Case 'Codex uses standalone installer, then verifies the installed binary' {
    $script:lookups = 0
    $script:calls = @()
    $env:SystemRoot = $Scratch
    function Find-SetupExecutable { $script:lookups++; if ($script:lookups -gt 1) { return '/installed/codex.exe' } }
    function Get-SetupDownload($Url, $Destination) {
        Assert ($Url -eq 'https://chatgpt.com/codex/install.ps1') 'Wrong vendor URL'
        Set-Content -LiteralPath $Destination -Value '# fixture only'
    }
    function Invoke-HiddenProcess($Executable, $Arguments) { $script:calls += ,@($Executable, $Arguments) }
    Invoke-SetupComponent 'codex' $Scratch ''
    Assert ($script:calls.Count -eq 2) 'Expected installation and verification'
    Assert ($script:calls[0][1] -contains '-NonInteractive') 'Vendor script could prompt'
    Assert ($script:calls[0][1] -contains '-File') 'Vendor script must be staged'
    Assert ($script:calls[1][0] -eq '/installed/codex.exe') 'Missing post-install verification'
}

Case 'Pi uses its vendor installer once Node.js is available, then verifies the launcher' {
    $script:lookups = 0
    $script:calls = @()
    function Find-SetupNode { return '/node.exe' }
    function Find-SetupExecutable { $script:lookups++; if ($script:lookups -gt 1) { return '/installed/pi.cmd' } }
    function Get-SetupDownload($Url, $Destination) {
        Assert ($Url -eq 'https://pi.dev/install.ps1') 'Wrong vendor URL'
        Set-Content -LiteralPath $Destination -Value '# fixture only'
    }
    function Invoke-HiddenProcess($Executable, $Arguments) { $script:calls += ,@($Executable, $Arguments) }
    Invoke-SetupComponent 'pi' $Scratch ''
    Assert ($script:calls.Count -eq 2) 'Expected installation and verification'
    Assert ($script:calls[0][1] -contains '-NonInteractive') 'Vendor script could prompt'
    Assert ($script:calls[1][0] -eq '/installed/pi.cmd') 'Missing post-install verification'
}

Case 'Pi without Node.js stops before downloading its installer' {
    function Find-SetupNode { return $null }
    function Find-SetupExecutable { return $null }
    function Get-SetupDownload { throw 'Unexpected download' }
    function Invoke-HiddenProcess { throw 'Unexpected script execution' }
    Expect-Failure { Invoke-SetupComponent 'pi' $Scratch '' } 'Node.js 22.19'
}

Case 'Failed vendor download stops before script execution' {
    function Find-SetupExecutable { return $null }
    function Get-SetupDownload { throw 'HTTP 403' }
    function Invoke-HiddenProcess { throw 'Unexpected script execution' }
    Expect-Failure { Invoke-SetupComponent 'codex' $Scratch '' } 'HTTP 403'
}

Case 'Installer success without a discoverable binary is a failure' {
    function Find-SetupExecutable { return $null }
    function Get-SetupDownload($Url, $Destination) { Set-Content -LiteralPath $Destination -Value '# fixture' }
    function Invoke-HiddenProcess {}
    Expect-Failure { Invoke-SetupComponent 'agy' $Scratch '' } 'executable could not be found'
}

Case 'Claude uses exact user-scoped silent WinGet installation' {
    $script:lookups = 0
    $script:args = $null
    function Find-SetupExecutable { $script:lookups++; if ($script:lookups -gt 1) { return '/claude.exe' } }
    function Install-SetupWinGet { return '/winget.exe' }
    function Invoke-HiddenProcess($Executable, $Arguments) {
        if ($Executable -eq '/winget.exe') { $script:args = $Arguments }
    }
    Invoke-SetupComponent 'claude' $Scratch ''
    foreach ($argument in @('--exact', 'Anthropic.ClaudeCode', '--silent', '--disable-interactivity', '--accept-package-agreements', '--accept-source-agreements')) {
        Assert ($script:args -contains $argument) "Missing WinGet argument $argument"
    }
    Assert (($script:args -join ' ') -match '--scope user') 'Wrong installation scope'
}

Case 'Existing WinGet is verified without bootstrapping App Installer' {
    function Find-SetupExecutable { return '/winget.exe' }
    function Invoke-HiddenProcess($Executable, $Arguments) { Assert ($Arguments[0] -eq '--version') 'WinGet not verified' }
    function Get-SetupDownload { throw 'Unexpected bootstrap' }
    Assert ((Install-SetupWinGet $Scratch) -eq '/winget.exe') 'Wrong WinGet resolution'
}

Case 'Missing WinGet installs official App Installer with x64 dependencies and verifies registration' {
    $script:lookups = 0
    $script:registered = $false
    function Find-SetupExecutable { $script:lookups++; if ($script:lookups -gt 1) { return '/winget.exe' } }
    function Get-SetupDownload($Url, $Destination) {
        if ($Url -eq 'https://api.github.com/repos/microsoft/winget-cli/releases/latest') {
            @{ assets = @(
                @{ name = 'DesktopAppInstaller_Dependencies.zip'; browser_download_url = 'https://github.com/microsoft/winget-cli/releases/download/test/dependencies.zip' },
                @{ name = 'Microsoft.DesktopAppInstaller_8wekyb3d8bbwe.msixbundle'; browser_download_url = 'https://github.com/microsoft/winget-cli/releases/download/test/installer.msixbundle' }
            ) } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $Destination
        } else { Set-Content -LiteralPath $Destination -Value 'fixture' }
    }
    function Expand-Archive($LiteralPath, $DestinationPath) {
        foreach ($arch in @('x64', 'arm64', 'x86')) {
            $folder = Join-Path $DestinationPath $arch
            New-Item -ItemType Directory -Path $folder -Force | Out-Null
            Set-Content -LiteralPath (Join-Path $folder 'dependency.appx') -Value 'fixture'
        }
    }
    function Add-AppxPackage($Path, $DependencyPath, $ErrorAction) {
        Assert ($Path.EndsWith('.msixbundle')) 'Wrong App Installer payload'
        Assert (@($DependencyPath).Count -eq 1 -and $DependencyPath[0] -match '[\\/]x64[\\/]') 'Wrong dependency architecture'
        Assert ($ErrorAction -eq 'Stop') 'AppX failure could be ignored'
        $script:registered = $true
    }
    function Invoke-HiddenProcess($Executable, $Arguments) {
        Assert ($script:registered -and $Executable -eq '/winget.exe' -and $Arguments[0] -eq '--version') 'WinGet was not verified after registration'
    }
    Assert ((Install-SetupWinGet $Scratch) -eq '/winget.exe') 'Missing WinGet after bootstrap'
}

Case 'Existing WebView2 is not reinstalled' {
    function Test-SetupWebView { return $true }
    function Invoke-HiddenProcess { throw 'Unexpected WebView2 installation' }
    Invoke-SetupComponent 'webview2' $Scratch ''
}

Case 'Unregistered runtime after installer success blocks setup' {
    function Test-SetupWebView { return $false }
    function Invoke-HiddenProcess {}
    $fixture = Join-Path $Scratch 'runtime fixture.exe'
    Set-Content -LiteralPath $fixture -Value 'fixture'
    Expect-Failure { Invoke-SetupComponent 'webview2' $Scratch $fixture } 'runtime was not registered'
}

# These run real child processes through the shipped runner, not installer mocks.
Initialize-ProcessRunner
$hostExe = (Get-Process -Id $PID).Path
Case 'Real runner preserves spaces, Unicode, quotes and trailing backslashes' {
    $values = @('space here', 'Zürich', 'a"b', 'C:\folder with space\', '$(must not execute)')
    $script = Join-Path $Scratch 'argument fixture.ps1'
    $output = Join-Path $Scratch 'arguments.json'
    Set-Content -LiteralPath $script -Value 'param([string] $OutputFile); ConvertTo-Json -InputObject $args | Set-Content -LiteralPath $OutputFile -Encoding UTF8'
    Invoke-HiddenProcess $hostExe (@('-NoLogo', '-NoProfile', '-NonInteractive', '-File', $script, $output) + $values) $Scratch 30
    $actual = @(Get-Content -LiteralPath $output -Raw | ConvertFrom-Json)
    Assert ($actual.Count -eq $values.Count) 'Argument count changed'
    for ($i = 0; $i -lt $values.Count; $i++) { Assert ($actual[$i] -ceq $values[$i]) "Argument $i was changed" }
}

Case 'Real runner propagates nonzero exit codes' {
    Expect-Failure { Invoke-HiddenProcess $hostExe @('-NoLogo', '-NoProfile', '-Command', 'exit 17') $Scratch 30 } '17'
}

Case 'Real runner enforces its process deadline' {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    Expect-Failure { Invoke-HiddenProcess $hostExe @('-NoLogo', '-NoProfile', '-Command', 'Start-Sleep 30') $Scratch 1 } 'exceeded'
    Assert ($timer.Elapsed.TotalSeconds -lt 8) 'Process deadline did not stop the child promptly'
}

Write-Host 'All installer helper tests passed. Windows Job Object, AppX and NSIS GUI checks require Windows.'
