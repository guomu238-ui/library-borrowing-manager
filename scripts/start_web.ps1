$ErrorActionPreference = 'Stop'

$rootDir = Split-Path -Parent $PSScriptRoot
$webExe = Join-Path $rootDir 'build\library_web.exe'
$uiIndex = Join-Path $rootDir 'ui-prototype\index.html'

function Format-WindowsCommandLineArg {
    param([Parameter(Mandatory = $true)][AllowEmptyString()][string]$Value)

    if ($Value.Length -gt 0 -and -not ($Value -match '[\s\t\n\v"]')) {
        return $Value
    }

    # 按 Windows CommandLineToArgvW 规则转义：引号前的连续反斜杠翻倍并加 \"，闭合引号前的尾部反斜杠翻倍
    $escaped = [regex]::Replace($Value, '(\\*)"', '$1$1\"')
    $escaped = [regex]::Replace($escaped, '(\\+)$', '$1$1')
    return '"' + $escaped + '"'
}

if (-not (Test-Path -LiteralPath $webExe)) {
    Write-Host ("[错误] 未找到编译产物：`"{0}`"" -f $webExe) -ForegroundColor Red
    Write-Host '请先在项目根目录运行 build.cmd 完成编译，再执行 start_web.cmd。'
    exit 1
}

if (-not (Test-Path -LiteralPath $uiIndex)) {
    Write-Host ("[错误] 未找到前端目录或 index.html：`"{0}`"" -f $uiIndex) -ForegroundColor Red
    exit 1
}

$openBrowser = $true
$hiddenWindow = $false
$forward = New-Object System.Collections.Generic.List[string]
$port = 4180

for ($i = 0; $i -lt $args.Count; $i++) {
    $a = [string]$args[$i]
    if ($a -eq '--no-browser') {
        $openBrowser = $false
        continue
    }
    if ($a -eq '--hidden') {
        $hiddenWindow = $true
        continue
    }
    $forward.Add($a)
    if ($a -eq '--port' -and ($i + 1) -lt $args.Count) {
        [void][int]::TryParse([string]$args[$i + 1], [ref]$port)
    } elseif ($a -like '--port=*') {
        [void][int]::TryParse($a.Substring(7), [ref]$port)
    }
}

# 启动前先探测本机端口是否已被其他程序或旧实例占用，防止误把已有服务当作本次启动成功
$inUse = $false
$probeClient = New-Object System.Net.Sockets.TcpClient
try {
    $ar = $probeClient.BeginConnect('127.0.0.1', $port, $null, $null)
    if ($ar.AsyncWaitHandle.WaitOne(120)) {
        try {
            $probeClient.EndConnect($ar)
            $inUse = $true
        } catch {
            $inUse = $false
        }
    }
} catch {
    $inUse = $false
} finally {
    $probeClient.Close()
}

if ($inUse) {
    Write-Host ('[错误] 127.0.0.1:{0} 端口已被其他程序或已运行实例占用。' -f $port) -ForegroundColor Red
    Write-Host '未启动重复实例，也未打开浏览器；请先关闭占用端口的程序后重试。'
    exit 1
}

$url = ('http://127.0.0.1:{0}/' -f $port)
$healthUrl = ('http://127.0.0.1:{0}/api/health' -f $port)

Write-Host ('正在启动本机只读服务：{0}' -f $webExe)
Write-Host ('目标地址：{0}' -f $url)

$sp = @{
    FilePath         = $webExe
    WorkingDirectory = $rootDir
    PassThru         = $true
}
if ($hiddenWindow) {
    $sp.WindowStyle = 'Hidden'
}
if ($forward.Count -gt 0) {
    $encodedArgs = @()
    foreach ($argItem in $forward) {
        $encodedArgs += (Format-WindowsCommandLineArg -Value $argItem)
    }
    $sp.ArgumentList = ($encodedArgs -join ' ')
}

$proc = Start-Process @sp
$ready = $false
$deadline = (Get-Date).AddSeconds(6)

while ((Get-Date) -lt $deadline) {
    $proc.Refresh()
    if ($proc.HasExited) {
        Write-Host ('[错误] library_web.exe 启动失败并已退出（退出码 {0}），端口 {1} 可能已被占用或参数无效。' -f $proc.ExitCode, $port) -ForegroundColor Red
        Write-Host '未打开浏览器，请排查占用进程后重试。'
        exit 1
    }
    try {
        $resp = Invoke-WebRequest -Uri $healthUrl -TimeoutSec 1 -UseBasicParsing
        if ($resp.StatusCode -eq 200) {
            $json = $resp.Content | ConvertFrom-Json
            $supportedModes = @('local-readonly', 'local-workbench')
            if ($json.ok -eq $true -and $json.app -eq 'library-borrowing-manager' -and ($supportedModes -contains [string]$json.mode)) {
                # 复核新启动的子进程本身未因端口竞争而退出
                Start-Sleep -Milliseconds 120
                $proc.Refresh()
                if (-not $proc.HasExited) {
                    $ready = $true
                    break
                }
            }
        }
    } catch {
        # 等待服务绑定完成
    }
    Start-Sleep -Milliseconds 100
}

if (-not $ready) {
    Write-Host ('[错误] 等待 {0} 就绪超时或健康检查身份不匹配，已终止本次启动。' -f $healthUrl) -ForegroundColor Red
    $proc.Refresh()
    if (-not $proc.HasExited) {
        Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
    }
    exit 1
}

Write-Host ('[就绪] library_web.exe 正在运行（PID {0}）。' -f $proc.Id)

if ($openBrowser) {
    $edge = Get-Command 'msedge.exe' -ErrorAction SilentlyContinue
    if ($edge) {
        Start-Process -FilePath $edge.Source -ArgumentList (Format-WindowsCommandLineArg -Value $url) | Out-Null
    } else {
        $pf86 = [Environment]::GetFolderPath('ProgramFilesX86')
        $edgeX86 = Join-Path $pf86 'Microsoft\Edge\Application\msedge.exe'
        if (Test-Path -LiteralPath $edgeX86) {
            Start-Process -FilePath $edgeX86 -ArgumentList (Format-WindowsCommandLineArg -Value $url) | Out-Null
        } else {
            Start-Process $url | Out-Null
        }
    }
    Write-Host ('已打开浏览器：{0}' -f $url)
}

Write-Host '提示：关闭弹出的 library_web.exe 服务窗口即可停止服务。'
exit 0
