# MedCheck-in — fazer o WSL (e com ele o Docker e a produção) subir no boot do Windows SEM login.
#
# Rodar UMA vez no PC, num PowerShell **como administrador**:
#
#   powershell -ExecutionPolicy Bypass -File \\wsl.localhost\Ubuntu\home\xbr\medcheckin\scripts\windows\medcheckin-boot.ps1
#
# O que faz (pode rodar de novo à vontade; refaz tudo do zero):
#  1. Recria a tarefa agendada "MedCheckin-WSL": no boot (e também no login), como o SEU usuário,
#     "executar estando o usuário conectado ou não" (pede a senha do Windows uma vez, numa janela
#     segura; ela fica guardada pelo Agendador, não aqui), com o caminho absoluto do wsl.exe e a
#     distribuição conferida. A tarefa antiga falhava no boot (resultado 2).
#  2. Energia: nunca suspender nem hibernar na tomada; desliga a hibernação (e com ela a
#     "inicialização rápida", que atrapalha o boot do WSL).
#  3. Windows Update: não reiniciar sozinho com usuário conectado (política; vale no Pro, e no Home
#     o Windows costuma respeitar) e horário ativo das 06:00 às 23:59.
#  4. Testa: dispara a tarefa agora e confere se o WSL respondeu.
# Ao final, a prova de verdade é a da parte 3 do docs/DEPLOY-CASA.md: reiniciar SEM fazer login e
# abrir o /api/health pelo celular no 4G.
param(
  [string]$Distro = 'Ubuntu',
  [string]$TaskName = 'MedCheckin-WSL'
)
$ErrorActionPreference = 'Stop'

function Ok($m) { Write-Host "OK   $m" -ForegroundColor Green }
function Info($m) { Write-Host "...  $m" }
function Fail($m) { Write-Host "ERRO $m" -ForegroundColor Red; exit 1 }

$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
  [Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { Fail 'abra o PowerShell como administrador (botão direito > Executar como administrador).' }

$wsl = Join-Path $env:WINDIR 'System32\wsl.exe'
if (-not (Test-Path $wsl)) { Fail "wsl.exe não encontrado em $wsl" }

# wsl -l -q sai em UTF-16 com NULs: limpa antes de comparar
$distros = (& $wsl -l -q) -replace "`0", '' | Where-Object { $_.Trim() } | ForEach-Object { $_.Trim() }
if ($distros -notcontains $Distro) {
  Fail ("distribuição '$Distro' não existe. Existentes: " + ($distros -join ', ') + ". Rode de novo com -Distro <nome>.")
}
Ok "distribuição $Distro encontrada"

$edition = (Get-CimInstance Win32_OperatingSystem).Caption
Info "Windows: $edition"

# ---- 1. tarefa agendada --------------------------------------------------------------------
$user = "$env:USERDOMAIN\$env:USERNAME"
$cred = Get-Credential -UserName $user -Message "Senha do Windows de $user (a tarefa roda no boot sem login)"
if (-not $cred) { Fail 'senha não informada.' }
$plain = $cred.GetNetworkCredential().Password

if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
  Info "tarefa antiga $TaskName removida"
}
# `sleep infinity` mantém o WSL vivo (sem nada rodando ele desliga); o systemd dele sobe o Docker,
# e o Docker sobe os containers (restart: unless-stopped).
$action = New-ScheduledTaskAction -Execute $wsl -Argument "-d $Distro --exec /bin/sh -c 'exec sleep infinity'"
$boot = New-ScheduledTaskTrigger -AtStartup
$boot.Delay = 'PT30S'
$logon = New-ScheduledTaskTrigger -AtLogOn -User $user
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Seconds 0) `
  -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)
try {
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger @($boot, $logon) -Settings $settings `
    -User $user -Password $plain -RunLevel Highest | Out-Null
} catch {
  Fail "não consegui criar a tarefa (senha errada?): $($_.Exception.Message)"
} finally {
  $plain = $null
}
$t = Get-ScheduledTask -TaskName $TaskName
if ($t.Principal.LogonType -ne 'Password') { Fail "a tarefa ficou com LogonType=$($t.Principal.LogonType), esperado Password" }
Ok "tarefa $TaskName criada: boot + login, como $user, sem precisar de login"

# ---- 2. energia ------------------------------------------------------------------------------
powercfg /change standby-timeout-ac 0 | Out-Null
powercfg /change hibernate-timeout-ac 0 | Out-Null
powercfg /hibernate off | Out-Null
Ok 'energia: sem suspensão, sem hibernação, sem inicialização rápida'

# ---- 3. Windows Update -----------------------------------------------------------------------
$au = 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate\AU'
New-Item -Path $au -Force | Out-Null
Set-ItemProperty -Path $au -Name NoAutoRebootWithLoggedOnUsers -Type DWord -Value 1
$ux = 'HKLM:\SOFTWARE\Microsoft\WindowsUpdate\UX\Settings'
New-Item -Path $ux -Force | Out-Null
Set-ItemProperty -Path $ux -Name ActiveHoursStart -Type DWord -Value 6
Set-ItemProperty -Path $ux -Name ActiveHoursEnd -Type DWord -Value 23
Ok 'Windows Update: sem reinício automático com usuário conectado; horário ativo 06:00–23:59'

# ---- 4. teste --------------------------------------------------------------------------------
Start-ScheduledTask -TaskName $TaskName
Start-Sleep -Seconds 20
$info = Get-ScheduledTaskInfo -TaskName $TaskName
$state = (Get-ScheduledTask -TaskName $TaskName).State
$docker = (& $wsl -d $Distro --exec sh -c 'systemctl is-active docker 2>/dev/null || echo inativo') -join ''
Info "tarefa: estado=$state, último resultado=$($info.LastTaskResult) (267009 = rodando, é o esperado)"
Info "docker no WSL: $docker"
if ($state -eq 'Running' -and $docker -eq 'active') {
  Ok 'pronto. Agora a prova: reinicie o PC, NÃO faça login, espere 3 min e abra o /api/health no celular (4G).'
} else {
  Fail 'a tarefa não ficou rodando ou o Docker não subiu. Mande a saída acima para o Claude.'
}
