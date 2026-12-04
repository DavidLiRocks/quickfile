param(
    [Parameter(Mandatory)] [string] $LegacySetup,
    [Parameter(Mandatory)] [string] $CandidateSetup,
    [Parameter(Mandatory)] [string] $EvidenceDirectory,
    [switch] $PortableCandidate,
    [switch] $FailureFixtures
)

$ErrorActionPreference = 'Stop'
$legacySetupPath = (Resolve-Path -LiteralPath $LegacySetup).Path
$candidateSetupPath = (Resolve-Path -LiteralPath $CandidateSetup).Path
$workspace = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
$evidenceRoot = [IO.Path]::GetFullPath((Join-Path $workspace 'test-results'))
$evidence = [IO.Path]::GetFullPath($EvidenceDirectory)
if (!$evidence.StartsWith($evidenceRoot + '\', [StringComparison]::OrdinalIgnoreCase) -or
    (Test-Path -LiteralPath $evidence)) {
    throw 'Choose a new evidence directory under test-results.'
}
$user = [Microsoft.Win32.Registry]::CurrentUser
$classes = [Microsoft.Win32.Registry]::ClassesRoot
$legacyKey = 'Software\Classes\Applications\quickfile.exe'
$candidateKey = 'Software\Classes\Applications\quickfile-reader.exe'
$uninstallKey = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\QuickFile'
$start = Join-Path ([Environment]::GetFolderPath('Programs')) 'QuickFile.lnk'
$desktop = Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'QuickFile.lnk'

function ReadValue($base, $key, $name) {
    $handle = $base.OpenSubKey($key)
    if ($handle) { try { $handle.GetValue($name) } finally { $handle.Dispose() } }
}

function HasKey($key) {
    $handle = $user.OpenSubKey($key)
    if ($handle) { $handle.Dispose(); return $true }
    return $false
}

function Defaults {
    $matrix = Get-Content -Raw -LiteralPath (Join-Path $workspace 'src/domain/file-types.json') | ConvertFrom-Json
    foreach ($extension in ($matrix | ForEach-Object extensions | Sort-Object)) {
        $choice = "Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.$extension\UserChoice"
        [ordered]@{
            extension = $extension
            choice = ReadValue $user $choice 'ProgId'
            choiceHash = ReadValue $user $choice 'Hash'
            userClass = ReadValue $user "Software\Classes\.$extension" ''
            effectiveClass = ReadValue $classes ".$extension" ''
        }
    }
}

function RunSetup($program, $arguments, $expectedCode = 0) {
    $process = Start-Process -FilePath $program -ArgumentList $arguments -WindowStyle Hidden -Wait -PassThru
    if ($process.ExitCode -ne $expectedCode) {
        throw "Expected setup exit $expectedCode, received $($process.ExitCode) from $program."
    }
}

function ExportKey($key, $name) {
    $export = Join-Path $evidence $name
    reg.exe export "HKCU\$key" $export /y | Out-Null
    if ($LASTEXITCODE) { throw 'Could not export the isolated QuickFile registration.' }
    (Get-FileHash -LiteralPath $export).Hash
}

function ExportPortable($name) {
    ExportKey $legacyKey $name
}

if ((Get-Process -Name quickfile,quickfile-reader -ErrorAction SilentlyContinue) -or
    (HasKey $legacyKey) -or (HasKey $candidateKey) -or (HasKey $uninstallKey) -or
    (Test-Path -LiteralPath $start,$desktop) -contains $true -or
    (Test-Path -LiteralPath (Join-Path $env:LOCALAPPDATA 'dev.quickfile.reader'))) {
    throw 'Use a test Windows user with QuickFile, its shortcuts and the portable registration absent.'
}

New-Item -ItemType Directory -Path $evidence | Out-Null
$install = Join-Path $evidence 'isolated installation'
$alternate = Join-Path $evidence 'disallowed upgrade directory'
$original = Defaults | ConvertTo-Json -Depth 4 -Compress
$original | Set-Content -Encoding utf8 -LiteralPath (Join-Path $evidence 'defaults-before.json')
RunSetup $legacySetupPath "/S /D=$install"
$legacyExe = Join-Path $install 'quickfile.exe'
$readerExe = Join-Path $install 'quickfile-reader.exe'
if (!(Test-Path -LiteralPath $legacyExe) -or (Test-Path -LiteralPath $readerExe) -or
    (ReadValue $user $uninstallKey 'MainBinaryName') -ne 'quickfile.exe' -or
    (ReadValue $user "$legacyKey\shell\open\command" '') -cne ('"{0}" "%1"' -f $legacyExe)) {
    throw 'The source installer did not create the original QuickFile installation.'
}
$legacyExeHash = (Get-FileHash -LiteralPath $legacyExe).Hash

if ($PortableCandidate) {
    $portableFolder = Join-Path $evidence 'portable'
    New-Item -ItemType Directory -Path $portableFolder | Out-Null
    $portableExe = Join-Path $portableFolder 'quickfile.exe'
    Copy-Item -LiteralPath $legacyExe -Destination $portableExe
    $key = $user.OpenSubKey($legacyKey, $true)
    try {
        $key.SetValue('Stage3TestOwner', 'isolated-upgrade-test')
        $key.SetValue('FriendlyAppName', 'QuickFile Portable Test')
        $command = $key.OpenSubKey('shell\open\command', $true)
        try { $command.SetValue('', ('"{0}" "%1"' -f $portableExe)) } finally { $command.Dispose() }
    } finally { $key.Dispose() }
    $portableHash = ExportPortable 'portable-before.reg'
}

$failureResults = [ordered]@{}
if ($FailureFixtures) {
    $legacyUninstaller = Join-Path $install 'uninstall.exe'
    function LegacySnapshot($tag) {
        [ordered]@{
            executable = (Get-FileHash -LiteralPath $legacyExe).Hash
            uninstaller = (Get-FileHash -LiteralPath $legacyUninstaller).Hash
            installEntry = ExportKey $uninstallKey "$tag-install.reg"
            openEntry = ExportPortable "$tag-open.reg"
            files = @(Get-ChildItem -LiteralPath $install -Force | Sort-Object Name | Select-Object -ExpandProperty Name)
        }
    }
    $initial = LegacySnapshot 'failure-before'
    function ConfirmFailedUpgrade($tag) {
        $actual = LegacySnapshot $tag
        if (($actual | ConvertTo-Json -Compress) -cne ($initial | ConvertTo-Json -Compress) -or
            (HasKey $candidateKey) -or (Test-Path -LiteralPath $alternate) -or
            (Defaults | ConvertTo-Json -Depth 4 -Compress) -cne $original) {
            throw "Failed upgrade changed the original installation or its registration ($tag)."
        }
        $actual
    }

    $sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
    $access = [Security.AccessControl.AccessControlSections]::Access
    $directory = Get-Item -LiteralPath $install
    $noCreate = [IO.FileSystemAclExtensions]::GetAccessControl($directory, $access)
    $directoryAcl = $noCreate.GetSecurityDescriptorSddlForm($access)
    $directoryRules = $noCreate.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
    $directoryProtected = $noCreate.AreAccessRulesProtected
    $create = [Security.AccessControl.FileSystemRights]::CreateFiles -bor [Security.AccessControl.FileSystemRights]::CreateDirectories
    $noCreate.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, $create, 'Deny'))
    try {
        [IO.FileSystemAclExtensions]::SetAccessControl($directory, $noCreate)
        RunSetup $candidateSetupPath "/S /D=$alternate" 1603
    } finally {
        $noCreate.SetSecurityDescriptorSddlForm($directoryAcl, $access)
        [IO.FileSystemAclExtensions]::SetAccessControl($directory, $noCreate)
    }
    $restoredDirectory = [IO.FileSystemAclExtensions]::GetAccessControl($directory, $access)
    $restoredRules = $restoredDirectory.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
    if ($restoredDirectory.AreAccessRulesProtected -ne $directoryProtected -or
        (Compare-Object $directoryRules $restoredRules -Property IdentityReference,FileSystemRights,AccessControlType,InheritanceFlags,PropagationFlags,IsInherited)) {
        throw 'The directory fixture ACL was not restored.'
    }
    $failureResults.stagingDenied = @{ exit = 1603; original = ConfirmFailedUpgrade 'staging-denied' }

    if (!$PortableCandidate) {
        $permissions = [Security.AccessControl.RegistryRights]::ReadPermissions -bor [Security.AccessControl.RegistryRights]::ChangePermissions
        $alias = $user.OpenSubKey("$legacyKey\shell\open\command", 'ReadWriteSubTree', $permissions)
        if (!$alias) { throw 'Cannot open the isolated legacy ACL.' }
        try {
            $noRegistration = $alias.GetAccessControl($access)
            $aliasAcl = $noRegistration.GetSecurityDescriptorSddlForm($access)
            $aliasRules = $noRegistration.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
            $aliasProtected = $noRegistration.AreAccessRulesProtected
            $noRegistration.AddAccessRule([Security.AccessControl.RegistryAccessRule]::new($sid, 'SetValue', 'Deny'))
            try {
                $alias.SetAccessControl($noRegistration)
                RunSetup $candidateSetupPath "/S /D=$alternate" 1603
            } finally {
                $noRegistration.SetSecurityDescriptorSddlForm($aliasAcl, $access)
                $alias.SetAccessControl($noRegistration)
            }
            $restoredAlias = $alias.GetAccessControl($access)
            $restoredRules = $restoredAlias.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
            if ($restoredAlias.AreAccessRulesProtected -ne $aliasProtected -or
                (Compare-Object $aliasRules $restoredRules -Property IdentityReference,RegistryRights,AccessControlType,InheritanceFlags,PropagationFlags,IsInherited)) {
                throw 'The legacy command ACL was not restored.'
            }
        } finally { $alias.Dispose() }
        $failureResults.registrationDenied = @{ exit = 1603; original = ConfirmFailedUpgrade 'registration-denied' }
    }

    # Allow reads and writes but withhold FILE_SHARE_DELETE from the old uninstaller.
    # This reaches the second publication after the new executable has moved in.
    $uninstallerLock = [IO.File]::Open($legacyUninstaller, 'Open', 'Read', 'ReadWrite')
    $watcher = [IO.FileSystemWatcher]::new($install, 'quickfile-reader.exe')
    $watcher.IncludeSubdirectories = $true
    $watcher.NotifyFilter = 'FileName'
    $eventPrefix = 'quickfile-replacement-' + [guid]::NewGuid()
    $eventNames = @('Created','Renamed','Deleted')
    try {
        foreach($name in $eventNames) {
            Register-ObjectEvent -InputObject $watcher -EventName $name -SourceIdentifier "$eventPrefix-$name" | Out-Null
        }
        $watcher.EnableRaisingEvents = $true
        RunSetup $candidateSetupPath "/S /D=$alternate" 1603
        $null = Wait-Event -SourceIdentifier "$eventPrefix-Deleted" -Timeout 2
        $events = @(Get-Event | Where-Object { $_.SourceIdentifier.StartsWith($eventPrefix) } |
            ForEach-Object { [ordered]@{change=$_.SourceEventArgs.ChangeType.ToString(); path=$_.SourceEventArgs.FullPath} })
    } finally {
        $watcher.Dispose()
        $uninstallerLock.Dispose()
        foreach($name in $eventNames) {
            Unregister-Event -SourceIdentifier "$eventPrefix-$name" -ErrorAction SilentlyContinue
            Remove-Event -SourceIdentifier "$eventPrefix-$name" -ErrorAction SilentlyContinue
        }
    }
    $added = @($events | Where-Object { $_.path -ceq $readerExe -and $_.change -in 'Created','Renamed' })
    $removed = @($events | Where-Object { $_.path -ceq $readerExe -and $_.change -eq 'Deleted' })
    if (!$added -or !$removed) { throw 'The failed replacement did not show the new executable publication and rollback.' }
    $failureResults.replacementDenied = @{ exit = 1603; original = ConfirmFailedUpgrade 'replacement-denied'; events = $events }
    $failureResults | ConvertTo-Json -Depth 6 | Set-Content -Encoding utf8 -LiteralPath (Join-Path $evidence 'failed-upgrades.json')
}

RunSetup $candidateSetupPath "/S /D=$alternate"
$openCommand = '"{0}" "%1"' -f $readerExe
if (!(Test-Path -LiteralPath $readerExe) -or ((Test-Path -LiteralPath $legacyExe,$alternate) -contains $true) -or
    (ReadValue $user $uninstallKey 'InstallLocation') -cne ('"{0}"' -f $install) -or
    (ReadValue $user $uninstallKey 'UninstallString') -cne ('"{0}\uninstall.exe"' -f $install) -or
    (ReadValue $user "$candidateKey\shell\open\command" '') -cne $openCommand) {
    throw 'The candidate did not upgrade the registered installation in place.'
}
if ($PortableCandidate) {
    if ((ExportPortable 'portable-after-upgrade.reg') -ne $portableHash) { throw 'Upgrade changed the portable registration.' }
} elseif ((ReadValue $user "$legacyKey\shell\open\command" '') -cne $openCommand -or
    (ReadValue $user $legacyKey 'QuickFileInstallerOwner') -ne 'dev.quickfile.reader') {
    throw 'The original Open With entry did not migrate to the new binary.'
}
if ((Defaults | ConvertTo-Json -Depth 4 -Compress) -cne $original) { throw 'Upgrade changed a file default.' }

$stale = Join-Path $evidence 'stale uninstall location'
New-Item -ItemType Directory -Path $stale | Out-Null
$installedUninstaller = Join-Path $install 'uninstall.exe'
$staleUninstaller = Join-Path $stale 'uninstall.exe'
Copy-Item -LiteralPath $installedUninstaller -Destination $staleUninstaller
$installedHash = (Get-FileHash -LiteralPath $readerExe).Hash
RunSetup $staleUninstaller "/S _?=$stale" 1603
RunSetup $staleUninstaller "/S _?=$(Join-Path $evidence 'ISOLATED INSTALLATION')" 1603
if ((Get-FileHash -LiteralPath $readerExe).Hash -ne $installedHash -or
    !(Test-Path -LiteralPath $staleUninstaller) -or
    (ReadValue $user $uninstallKey 'InstallLocation') -cne ('"{0}"' -f $install) -or
    (ReadValue $user "$candidateKey\shell\open\command" '') -cne $openCommand) {
    throw 'The stale uninstaller changed the current installation.'
}

$quiet = ReadValue $user $uninstallKey 'QuietUninstallString'
if ($quiet -notmatch '^"([^"]+)" (-NoProfile -NonInteractive -Command "[^"]+")$') {
    throw 'Missing registered quiet uninstall command.'
}
RunSetup $Matches[1] $Matches[2]
if ((HasKey $candidateKey) -or (HasKey $uninstallKey) -or
    ((Test-Path -LiteralPath $readerExe,$start,$desktop) -contains $true) -or
    (Defaults | ConvertTo-Json -Depth 4 -Compress) -cne $original) {
    throw 'Uninstall did not remove the scoped registration and shortcuts or changed a default.'
}
if ($PortableCandidate) {
    if ((ExportPortable 'portable-after-uninstall.reg') -ne $portableHash -or
        (ReadValue $user $legacyKey 'Stage3TestOwner') -cne 'isolated-upgrade-test') {
        throw 'Uninstall changed the isolated portable registration.'
    }
    $user.DeleteSubKeyTree($legacyKey)
} elseif (HasKey $legacyKey) {
    throw 'The owned compatibility entry remained after uninstall.'
}

$result = [ordered]@{
    legacySetupSha256 = (Get-FileHash -LiteralPath $legacySetupPath).Hash
    candidateSetupSha256 = (Get-FileHash -LiteralPath $candidateSetupPath).Hash
    legacyExecutableSha256 = $legacyExeHash
    installedExecutableSha256 = $installedHash
    originalPath = $install
    portableCandidate = [bool]$PortableCandidate
    staleUninstallExit = 1603
    caseMismatchUninstallExit = 1603
    failedUpgrades = @($failureResults.Keys)
}
$result | ConvertTo-Json | Tee-Object -FilePath (Join-Path $evidence 'result.json')
