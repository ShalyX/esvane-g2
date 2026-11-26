$ErrorActionPreference = 'Stop'
$apiRoot = $PSScriptRoot
$envPath = Join-Path $apiRoot '.env.local'
$dataPath = Join-Path $apiRoot 'data'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent().Name

if (Test-Path $envPath) {
  Write-Host 'Existing .env.local preserved. No key was replaced.'
} else {
  $bytes = New-Object byte[] 32
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
  $key = [Convert]::ToBase64String($bytes)
  [Array]::Clear($bytes, 0, $bytes.Length)

  $content = @"
APP_ENCRYPTION_KEY=$key
NODE_ENV=development
HOST=127.0.0.1
PORT=8787
DATABASE_PATH=./data/spot-guard.sqlite
CORS_ALLOWED_ORIGINS=http://127.0.0.1:5173,http://localhost:5173
TRUST_PROXY=false
"@
  [IO.File]::WriteAllText($envPath, $content, [Text.UTF8Encoding]::new($false))
  Write-Host 'Created .env.local with a fresh 256-bit key.'
}

New-Item -ItemType Directory -Force -Path $dataPath | Out-Null
& icacls $envPath /inheritance:r /grant:r "$($identity):(F)" "SYSTEM:(F)" "BUILTIN\Administrators:(F)" | Out-Null
& icacls $dataPath /inheritance:r /grant:r "$($identity):(OI)(CI)(F)" "SYSTEM:(OI)(CI)(F)" "BUILTIN\Administrators:(OI)(CI)(F)" /T | Out-Null
Write-Host 'Development encryption key and SQLite storage are ready; local ACLs are restricted.'
