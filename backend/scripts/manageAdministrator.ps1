param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('grant', 'revoke', 'migrate')]
    [string]$Action
)

$ErrorActionPreference = 'Stop'
$databaseSecret = $adminSecret = $confirmation = $null
$exitCode = 1
try {
    $request = @{ action = $Action.ToLowerInvariant() }
    if ($Action -ne 'migrate') {
        $request.email = Read-Host 'Penguin Search YSU email to update'
        if ([string]::IsNullOrWhiteSpace($request.email)) { throw 'Enter the account email.' }
    }
    if ($Action -eq 'grant') {
        $adminSecret = Read-Host 'New Penguin Search administrator password (15 to 128 characters)' -AsSecureString
        if ($adminSecret.Length -eq 0) { throw 'Enter an administrator password.' }
        $confirmation = Read-Host 'Confirm the new administrator password' -AsSecureString
        $request.administratorPassword = [System.Net.NetworkCredential]::new('', $adminSecret).Password
        $retyped = [System.Net.NetworkCredential]::new('', $confirmation).Password
        if (![string]::Equals($request.administratorPassword, $retyped, [System.StringComparison]::Ordinal)) {
            throw 'The two administrator passwords did not match. Run the command again.'
        }
    }
    $databaseSecret = Read-Host 'Local PostgreSQL postgres password' -AsSecureString
    if ($databaseSecret.Length -eq 0) { throw 'Enter the PostgreSQL postgres password.' }
    $request.password = [System.Net.NetworkCredential]::new('', $databaseSecret).Password

    # Windows PowerShell otherwise uses ASCII for text piped to Node.
    $OutputEncoding = [System.Text.UTF8Encoding]::new($false)
    $request | ConvertTo-Json -Compress | & node (Join-Path $PSScriptRoot 'manageAdministrator.js')
    $exitCode = $LASTEXITCODE
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
} finally {
    foreach ($secret in @($databaseSecret, $adminSecret, $confirmation)) {
        if ($null -ne $secret) { $secret.Dispose() }
    }
}

exit $exitCode
