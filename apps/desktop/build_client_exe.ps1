$ErrorActionPreference = 'Stop'
$root = 'C:\Users\HMZ\.gemini\antigravity\scratch\print-master-erp'
$outDir = Join-Path $root 'CLIENT_RELEASE'
$stage = Join-Path $outDir 'stage'
$zipPath = Join-Path $outDir 'payload.zip'
$finalExe = Join-Path $outDir 'PRINT_MASTER_ERP_FOR_CLIENT.exe'

if (Test-Path $stage) { Remove-Item -Recurse -Force $stage }
if (Test-Path $zipPath) { Remove-Item -Force $zipPath }
New-Item -ItemType Directory -Force -Path $stage | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $stage 'runtime') | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $stage 'apps\api') | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $stage 'apps\web') | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $stage 'packages\shared') | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $stage 'database') | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $stage 'node_modules') | Out-Null

# 1. Launcher, version manifest & bundled Node.js runtime
Copy-Item (Join-Path $root 'PRINT_MASTER_ERP.exe') (Join-Path $stage 'PRINT_MASTER_ERP.exe')
Copy-Item (Join-Path $root 'version.json') (Join-Path $stage 'version.json')
Copy-Item (Get-Command node).Source (Join-Path $stage 'runtime\node.exe')
Copy-Item (Join-Path $root 'package.json') (Join-Path $stage 'package.json')

# 2. Compiled API, Web UI, Shared, and SQLite Migrations
Copy-Item -Recurse (Join-Path $root 'apps\api\dist') (Join-Path $stage 'apps\api\dist')
Copy-Item (Join-Path $root 'apps\api\package.json') (Join-Path $stage 'apps\api\package.json')
Copy-Item -Recurse (Join-Path $root 'apps\web\dist') (Join-Path $stage 'apps\web\dist')
Copy-Item -Recurse (Join-Path $root 'packages\shared\dist') (Join-Path $stage 'packages\shared\dist')
Copy-Item (Join-Path $root 'packages\shared\package.json') (Join-Path $stage 'packages\shared\package.json')
Copy-Item -Recurse (Join-Path $root 'database\migrations') (Join-Path $stage 'database\migrations')

# 3. Runtime node_modules (skipping dev/build-only packages)
$skipTop = @(
  'typescript','vitest','vite','esbuild','@esbuild','@rollup','@fontsource','@types',
  '@vitejs','tailwindcss','postcss','autoprefixer','lucide-react','react','react-dom',
  'tsx','tinypool','vite-node','@vitest','jsdom','caniuse-lite','@print-master',
  '.bin','@babel','@jridgewell','lightningcss','rollup','browserslist','electron-to-chromium',
  'prettier','eslint','@typescript-eslint','playwright','puppeteer','chai','expect-type'
)
$nmSrc = Join-Path $root 'node_modules'
$nmDst = Join-Path $stage 'node_modules'
Get-ChildItem -Path $nmSrc -Force | ForEach-Object {
  if ($skipTop -contains $_.Name) { return }
  Copy-Item -Recurse -Force $_.FullName (Join-Path $nmDst $_.Name)
}

# Materialize @print-master/shared as a real folder (no symlink!)
$sharedPkgDst = Join-Path $nmDst '@print-master\shared'
New-Item -ItemType Directory -Force -Path $sharedPkgDst | Out-Null
Copy-Item (Join-Path $root 'packages\shared\package.json') (Join-Path $sharedPkgDst 'package.json')
Copy-Item -Recurse (Join-Path $root 'packages\shared\dist') (Join-Path $sharedPkgDst 'dist')

# 4. Compress stage -> payload.zip
Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory($stage, $zipPath, [System.IO.Compression.CompressionLevel]::Optimal, $false)

# 5. Compile single self-extracting client EXE
& 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe' `
  /nologo /target:winexe /optimize+ `
  /r:System.Windows.Forms.dll `
  /r:System.Drawing.dll `
  /r:System.IO.Compression.dll `
  /r:System.IO.Compression.FileSystem.dll `
  /r:Microsoft.CSharp.dll `
  /resource:"$zipPath,payload.zip" `
  /out:"$finalExe" `
  (Join-Path $root 'apps\desktop\PrintMasterClientSetup.cs')

if ($LASTEXITCODE -ne 0) { throw "csc compilation failed" }

# 6. Clean temporary staging files
Remove-Item -Recurse -Force $stage
Remove-Item -Force $zipPath

$item = Get-Item $finalExe
Write-Output ("CLIENT_EXE_BUILT=" + $item.FullName + " | SIZE_MB=" + [Math]::Round($item.Length / 1MB, 2))
