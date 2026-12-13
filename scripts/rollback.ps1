# B10-028 / B9-022：回滚脚本。把插件目录恢复到最近一次更新前的备份，并校验入口文件。
# 用法：
#   powershell -ExecutionPolicy Bypass -File scripts/rollback.ps1
#   powershell -ExecutionPolicy Bypass -File scripts/rollback.ps1 -BackupDir "C:\Users\你\.dsh\local-llm\backups\plugin-20261210-120000"
#   powershell -ExecutionPolicy Bypass -File scripts/rollback.ps1 -Force
#
# 安全边界：
#   - 数据目录是 %USERPROFILE%\.dsh\local-llm（不是 %LOCALAPPDATA%\dsh-plugin-local-llm）
#   - 只接受 backups 下、同时含 package.json + src\index.mjs 的 plugin-* 备份
#   - 拒绝把盘符根目录、用户主目录、LOCALAPPDATA、Program Files 当 InstallDir
#   - 覆盖前先完整复制到 before-rollback-*，复制失败就不删

param(
  [string]$InstallDir = (Split-Path -Parent $PSScriptRoot),
  [string]$BackupDir = "",
  [switch]$Force
)

$ErrorActionPreference = "Stop"

function Resolve-FullPath([string]$PathValue, [string]$Label) {
  if ([string]::IsNullOrWhiteSpace($PathValue)) { throw "$Label 不能为空" }
  if (-not (Test-Path -LiteralPath $PathValue)) { throw "$Label 不存在：$PathValue" }
  return (Resolve-Path -LiteralPath $PathValue).Path.TrimEnd('\')
}

function Test-PluginTree([string]$Dir) {
  if (-not (Test-Path -LiteralPath $Dir -PathType Container)) { return $false }
  return (Test-Path -LiteralPath (Join-Path $Dir "package.json") -PathType Leaf) -and
         (Test-Path -LiteralPath (Join-Path $Dir "src\index.mjs") -PathType Leaf) -and
         (Test-Path -LiteralPath (Join-Path $Dir "lib\client.js") -PathType Leaf)
}

$dataDir = Join-Path $env:USERPROFILE ".dsh\local-llm"
$backupRoot = Join-Path $dataDir "backups"

$InstallDir = Resolve-FullPath $InstallDir "插件目录"
if ($InstallDir -match '^[A-Za-z]:$' -or
    $InstallDir -eq $env:USERPROFILE.TrimEnd('\') -or
    $InstallDir -eq $env:LOCALAPPDATA.TrimEnd('\') -or
    $InstallDir -match '(?i)^[A-Za-z]:\\Program Files') {
  throw "拒绝把系统/用户根目录当作插件目录：$InstallDir"
}
if (-not (Test-PluginTree $InstallDir)) {
  throw "插件目录不完整（需要 package.json、src\index.mjs、lib\client.js）：$InstallDir"
}

if (-not $BackupDir) {
  if (-not (Test-Path -LiteralPath $backupRoot -PathType Container)) { throw "没有找到备份目录：$backupRoot" }
  $latest = Get-ChildItem -LiteralPath $backupRoot -Directory |
    Where-Object { $_.Name -like 'plugin-*' -and $_.Name -notlike 'plugin-source-*' } |
    Where-Object { Test-PluginTree $_.FullName } |
    Sort-Object LastWriteTime -Descending |
    Select-Object -First 1
  if (-not $latest) { throw "backups 下没有可用的 plugin-* 完整备份：$backupRoot" }
  $BackupDir = $latest.FullName
}

$BackupDir = Resolve-FullPath $BackupDir "备份目录"
$expectedPrefix = (Resolve-Path -LiteralPath $backupRoot).Path.TrimEnd('\') + '\'
if (-not $BackupDir.StartsWith($expectedPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
  throw "备份目录必须位于 $backupRoot 下：$BackupDir"
}
if ($BackupDir -eq $InstallDir -or $BackupDir.StartsWith($InstallDir + '\', [System.StringComparison]::OrdinalIgnoreCase)) {
  throw "备份目录不能是插件目录本身或它的子目录：$BackupDir"
}
if (-not (Test-PluginTree $BackupDir)) {
  throw "备份不完整（需要 package.json、src\index.mjs、lib\client.js）：$BackupDir"
}

if (-not $Force) {
  $answer = Read-Host "将用备份覆盖 $InstallDir。输入 ROLLBACK 继续"
  if ($answer -ne "ROLLBACK") { Write-Output "已取消"; exit 1 }
}

$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$safety = Join-Path $backupRoot "before-rollback-$stamp"
New-Item -ItemType Directory -Force -Path $safety | Out-Null
try {
  Copy-Item -Path (Join-Path $InstallDir "*") -Destination $safety -Recurse -Force
  if (-not (Test-PluginTree $safety)) { throw "回滚前现场复制不完整，已停止，未删除任何文件" }
} catch {
  throw "回滚前现场备份失败，已停止：$($_.Exception.Message)"
}

$incoming = "$InstallDir.incoming-$stamp"
$aside = "$InstallDir.replaced-$stamp"
$movedAside = $false
try {
  # 先拷到 incoming，校验通过后再换名；不再“先清空 InstallDir 再复制”。
  New-Item -ItemType Directory -Force -Path $incoming | Out-Null
  Copy-Item -Path (Join-Path $BackupDir "*") -Destination $incoming -Recurse -Force
  if (-not (Test-PluginTree $incoming)) { throw "待替换目录不完整，已停止（原目录未动）" }
  if (Test-Path -LiteralPath $InstallDir) {
    Rename-Item -LiteralPath $InstallDir -NewName (Split-Path -Leaf $aside) -Force
    $movedAside = $true
  }
  Rename-Item -LiteralPath $incoming -NewName (Split-Path -Leaf $InstallDir) -Force
  if (-not (Test-PluginTree $InstallDir)) { throw "回滚后目录不完整" }
  if ($movedAside -and (Test-Path -LiteralPath $aside)) {
    Remove-Item -LiteralPath $aside -Recurse -Force -ErrorAction SilentlyContinue
  }
} catch {
  $err = $_.Exception.Message
  # 换名失败时原目录还在，绝不能删；只有已经挪走原目录才做恢复。
  if (-not $movedAside) {
    if (Test-Path -LiteralPath $incoming) { try { Remove-Item -LiteralPath $incoming -Recurse -Force } catch {} }
    throw "回滚未执行，原目录保持不变：$err"
  }
  if (Test-Path -LiteralPath $InstallDir) { try { Remove-Item -LiteralPath $InstallDir -Recurse -Force } catch {} }
  if (Test-Path -LiteralPath $aside) {
    try { Rename-Item -LiteralPath $aside -NewName (Split-Path -Leaf $InstallDir) -Force } catch {}
  }
  if (-not (Test-Path -LiteralPath (Join-Path $InstallDir "package.json"))) {
    # 换名恢复也失败时，最后从 before-rollback 现场整树拷回。
    New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
    Copy-Item -Path (Join-Path $safety "*") -Destination $InstallDir -Recurse -Force
  }
  throw "回滚失败，已从现场备份恢复：$err"
}
$pkg = Join-Path $InstallDir "package.json"
$version = (Get-Content -LiteralPath $pkg -Raw | ConvertFrom-Json).version
Write-Output "回滚完成：$version（备份：$BackupDir）"
Write-Output "回滚前现场保存在：$safety"
