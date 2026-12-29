param(
    [string]$Version,
    [switch]$KeepVersion,
    [string]$Fnpack
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$root = $PSScriptRoot
$srcDir = Join-Path $root "src"
$manifest = Join-Path $srcDir "manifest"
$output = Join-Path $root "moonlight.fpk"

if (-not (Test-Path -LiteralPath $manifest)) {
    throw "找不到 manifest：$manifest"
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
    throw "版本号格式应为 x.y.z，例如 1.1.6；实际输入：$newVersion"
}

if ($newVersion -ne $current) {
    $value = $m.Groups["value"]
    $updated = $text.Substring(0, $value.Index) + $newVersion + $text.Substring($value.Index + $value.Length)
    [System.IO.File]::WriteAllText($manifest, $updated, (New-Object System.Text.UTF8Encoding($false)))
    Write-Host "已将 manifest 版本更新为：$newVersion"
} else {
    Write-Host "版本保持不变：$newVersion"
}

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

Push-Location $root
try {
    if (Test-Path -LiteralPath $output) { Remove-Item -LiteralPath $output -Force }
    & $fnpackTool build --nosign -d $srcDir
    if ($LASTEXITCODE -ne 0) { throw "fnpack 打包失败（退出码 $LASTEXITCODE）" }
    if (-not (Test-Path -LiteralPath $output)) { throw "未生成 $output" }
    $size = (Get-Item -LiteralPath $output).Length
    Write-Host ("打包完成：{0}（{1:N0} 字节）" -f $output, $size)
} finally {
    Pop-Location
}
