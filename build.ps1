param(
    [string]$Version,
    [switch]$KeepVersion,
    [string]$Fnpack
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$root = $PSScriptRoot
$srcDir = Join-Path $root "src"
$distDir = Join-Path $root "dist"
$manifest = Join-Path $srcDir "manifest"

if (-not (Test-Path -LiteralPath $manifest)) {
    throw "找不到 manifest：$manifest"
}

function Get-ManifestValue([string]$Key) {
    $m = [regex]::Match(([System.IO.File]::ReadAllText($manifest)), "(?m)^$([regex]::Escape($Key))\s*=\s*(?<value>[^\r\n]+)")
    if (-not $m.Success) { throw "manifest 中未找到 $Key 字段" }
    return $m.Groups["value"].Value.Trim()
}

function Resolve-Fnpack {
    param([string]$Explicit)
    if ($Explicit) {
        if (Test-Path -LiteralPath $Explicit) { return (Resolve-Path -LiteralPath $Explicit).Path }
        throw "找不到 fnpack：$Explicit"
    }
    $found = Get-Command fnpack -CommandType Application -ErrorAction SilentlyContinue
    if ($found) { return $found.Source }
    foreach ($c in @((Join-Path $root "fnpack.exe"), (Join-Path $root "_tools\fnpack.exe"))) {
        if (Test-Path -LiteralPath $c) { return (Resolve-Path -LiteralPath $c).Path }
    }
    $spaces = Join-Path $env:USERPROFILE "WorkBuddy\spaces"
    if (Test-Path -LiteralPath $spaces) {
        $hits = Get-ChildItem -Path $spaces -Filter "fnpack.exe" -Recurse -File -ErrorAction SilentlyContinue |
            Sort-Object LastWriteTime -Descending
        if ($hits) { return $hits[0].FullName }
    }
    throw "找不到 fnpack.exe，请将它放到项目根目录或用 -Fnpack 指定路径。"
}

$text = [System.IO.File]::ReadAllText($manifest)
$m = [regex]::Match($text, '(?m)^(?<prefix>version\s*=\s*)(?<value>[^\r\n]+)')
if (-not $m.Success) { throw "manifest 中未找到 version 字段" }
$current = $m.Groups["value"].Value.Trim()
Write-Host "当前版本：$current"

if ($Version -and $KeepVersion) {
    throw "不能同时使用 -Version 和 -KeepVersion"
}

if ($KeepVersion) {
    $newVersion = $current
} elseif ($Version) {
    $newVersion = $Version.Trim()
} else {
    $typed = Read-Host "输入新版本号（直接回车保持 $current）"
    $newVersion = if ([string]::IsNullOrWhiteSpace($typed)) { $current } else { $typed.Trim() }
}

if ($newVersion -notmatch '^\d+\.\d+\.\d+$') {
    throw "版本号格式应为 x.y.z，例如 0.1.0；实际输入：$newVersion"
}

if ($newVersion -ne $current) {
    $value = $m.Groups["value"]
    $updated = $text.Substring(0, $value.Index) + $newVersion + $text.Substring($value.Index + $value.Length)
    [System.IO.File]::WriteAllText($manifest, $updated, (New-Object System.Text.UTF8Encoding($false)))
    Write-Host "已将 manifest 版本更新为：$newVersion"
} else {
    Write-Host "版本保持不变：$newVersion"
}

$platform = Get-ManifestValue "platform"
$osMinVersion = Get-ManifestValue "os_min_version"
$appName = Get-ManifestValue "appname"
$output = Join-Path $distDir ("{0}_{1}_{2}.fpk" -f $appName, $newVersion, $platform)

Write-Host "支持版本：v$newVersion（飞牛 OS >= $osMinVersion）"
Write-Host "支持架构：$platform（飞牛平台字段；内置 Linux x86_64 musl 静态二进制，非 32 位）"
Write-Host "产物名称：$(Split-Path -Leaf $output)"
$fnpackTool = Resolve-Fnpack -Explicit $Fnpack
Write-Host "使用打包工具：$fnpackTool"
Write-Host "打包源目录：$srcDir"

# fnpack 仅将 LICENSE 提到 FPK 根目录，故将第三方声明合并到 src/LICENSE 一并分发；
# 根目录 LICENSE 与 THIRD-PARTY-NOTICES.md 为唯一维护源，无需手工同步 src 副本。
$rootLicense = Join-Path $root "LICENSE"
$rootNotice = Join-Path $root "THIRD-PARTY-NOTICES.md"
if (Test-Path -LiteralPath $rootLicense) {
    $licenseText = [System.IO.File]::ReadAllText($rootLicense)
    if (Test-Path -LiteralPath $rootNotice) {
        $noticeText = [System.IO.File]::ReadAllText($rootNotice)
        $licenseText = $licenseText.TrimEnd("`r", "`n") + "`n`n" + ("-" * 70) + "`n" + $noticeText.TrimEnd("`r", "`n") + "`n"
    }
    [System.IO.File]::WriteAllText((Join-Path $srcDir "LICENSE"), $licenseText, (New-Object System.Text.UTF8Encoding($false)))
}

if (-not (Test-Path -LiteralPath $distDir)) {
    New-Item -ItemType Directory -Path $distDir -Force | Out-Null
}
$rawOutput = Join-Path $distDir ($appName + ".fpk")

Push-Location $distDir
try {
    foreach ($p in @($output, $rawOutput)) {
        if (Test-Path -LiteralPath $p) { Remove-Item -LiteralPath $p -Force }
    }
    & $fnpackTool build --nosign -d $srcDir
    if ($LASTEXITCODE -ne 0) { throw "fnpack 打包失败（退出码 $LASTEXITCODE）" }
    if (-not (Test-Path -LiteralPath $rawOutput)) { throw "fnpack 未生成 $rawOutput" }
    Move-Item -LiteralPath $rawOutput -Destination $output -Force
    $size = (Get-Item -LiteralPath $output).Length
    Write-Host ("打包完成：{0}（{1:N0} 字节）" -f $output, $size)
} finally {
    Pop-Location
}
