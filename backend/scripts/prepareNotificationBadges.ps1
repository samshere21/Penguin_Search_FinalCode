$ErrorActionPreference = 'Stop'
$migrationFile = Join-Path $PSScriptRoot 'installAttention.js'
$previousPassword = [Environment]::GetEnvironmentVariable('PENGUIN_MIGRATION_PASSWORD', 'Process')
$secret = $null
$resultCode = 1

try {
    & node $migrationFile --check
    $resultCode = $LASTEXITCODE
    if ($resultCode -eq 2) {
        if ([string]::IsNullOrEmpty($previousPassword)) {
            $secret = Read-Host 'Enter the local PostgreSQL postgres password for migration 013' -AsSecureString
            if ($secret.Length -eq 0) { throw 'A PostgreSQL password is required.' }
            $env:PENGUIN_MIGRATION_PASSWORD = [System.Net.NetworkCredential]::new('', $secret).Password
        }
        & node $migrationFile --apply
        $resultCode = $LASTEXITCODE
    }
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    $resultCode = 1
} finally {
    if ($null -ne $secret) {
        if ($null -eq $previousPassword) {
            Remove-Item -LiteralPath 'Env:PENGUIN_MIGRATION_PASSWORD' -ErrorAction SilentlyContinue
        } else {
            $env:PENGUIN_MIGRATION_PASSWORD = $previousPassword
        }
        $secret.Dispose()
    }
}

exit $resultCode
