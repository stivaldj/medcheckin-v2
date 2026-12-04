# DEPLOY-VPS: tirar o MedCheck-in do PC de casa e levar para uma VPS da Magalu Cloud

Este é o caminho de migração do deploy de [`DEPLOY-CASA.md`](DEPLOY-CASA.md), que roda num PC com WSL2 e
Tailscale Funnel, para uma VM na Magalu Cloud. O deploy com domínio próprio está em [`DEPLOY.md`](DEPLOY.md),
e backup e restore estão no [`RUNBOOK.md`](RUNBOOK.md). Os mesmos arquivos de compose continuam valendo.

## 1. Quando migrar

Migre agora. O PC de casa não está entregando o que o piloto precisa:

- desde 13/10 ele caiu **7 vezes** sem desligar direito;
- ficou **fora do ar de 25/10 a 03/12**, mais de 5 semanas sem lembretes e sem alertas para a médica;
- o WSL só sobe depois que alguém faz login no Windows (o plano B da parte 3 do DEPLOY-CASA). Depois de
  qualquer queda de energia ou reinício do Windows Update, o sistema fica parado até alguém entrar no PC.

Uma VM fica ligada sem depender de energia, de login nem de Windows Update. Ela também tira dado de
saúde de um PC doméstico (LGPD art. 11).

## 2. Tamanho e preço

Os preços vêm da tabela oficial em <https://docs.magalu.cloud/docs/computing/virtual-machine/instance-types-and-pricing/pricing>,
consultada em 04/12/2026. A página diz que os valores valem em 02/10/2026. Eles estão em R$ com impostos
e são cobrados por segundo; o valor mensal é a referência de 730 h. br-se1 (Sudeste) e br-ne1 (Nordeste)
têm o mesmo preço na classe BV.

| Uso             | Classe BV: vCPU / RAM / disco | R$/mês (ref.) |
| --------------- | ----------------------------- | ------------- |
| **Recomendado** | 2 vCPU / 4 GB / 40 GB         | **102,99**    |
| Mínimo          | 2 vCPU / 2 GB / 20 GB         | 69,99         |
| Folga           | 2 vCPU / 8 GB / 40 GB         | 139,99        |

Hoje o IP público e o snapshot da instância não são cobrados, mas a página avisa que isso pode mudar.
Instância desligada não paga.

Por que **2 vCPU / 4 GB / 40 GB**, região **br-se1**:

- **RAM.** Em uso, a carga é pequena: web Next.js com 300 a 500 MB, scheduler Node com cerca de 100 MB,
  Postgres com cerca de 100 MB, Caddy, Tailscale e o container de backup. Tudo cabe em cerca de 1 GB. O
  que pesa é o `--build` das imagens a cada atualização: o build do Next.js passa fácil de 1,5 GB. Com
  4 GB ele roda sem swap e sem derrubar o app que está no ar.
- **Disco.** O banco tem cerca de 1 MB. Mas as imagens Docker (cerca de 350 + 260 MB), o cache de build,
  14 dias de backup e os anexos ocupam vários GB com o tempo. Com 40 GB não é preciso vigiar o disco.
- **vCPU.** Com 1 vCPU o build fica lento e o app responde mal enquanto ele roda.
- **Região.** São Paulo fica mais perto dos usuários e dos servidores de push e de e-mail. O preço é igual.

**Mínimo** (2 vCPU / 2 GB / 20 GB, R$ 69,99): funciona, mas exige um swap de 2 GB (passo 3.2) e um
`docker system prune` de vez em quando. Abaixo disso, com 1 GB, não vale a pena: o build vai falhar.

## 3. Passos da migração

Faça os passos 3.1 a 3.6 **antes** da janela, com o PC ainda no ar. Na janela entram só os passos 3.7 a
3.9. Nos comandos, `medcheckin-wsl` é o SSH do PC (DEPLOY-CASA, parte 13) e `medcheckin-vps` é a VM nova.

### 3.1 Criar a VM

No console da Magalu Cloud, crie a VM: região br-se1, imagem **Ubuntu 24.04 LTS**, tipo BV 2 vCPU /
4 GB / 40 GB, IP público, e a sua chave SSH pública (a do Mac). No grupo de segurança, libere a entrada
**só da porta 22**. Na opção B (seção 4), libere também 80 e 443.

### 3.2 Hardening mínimo

Entre com o usuário padrão da imagem (em geral `ubuntu`) e crie um usuário próprio:

```bash
sudo adduser --disabled-password --gecos "" deploy
sudo usermod -aG sudo deploy && echo 'deploy ALL=(ALL) NOPASSWD:ALL' | sudo tee /etc/sudoers.d/deploy
sudo install -d -m 700 -o deploy -g deploy /home/deploy/.ssh
sudo install -m 600 -o deploy -g deploy ~/.ssh/authorized_keys /home/deploy/.ssh/authorized_keys
# SSH só com chave, sem root
printf 'PasswordAuthentication no\nKbdInteractiveAuthentication no\nPermitRootLogin no\n' | sudo tee /etc/ssh/sshd_config.d/60-medcheckin.conf
sudo systemctl restart ssh
# firewall (na opção B acrescente: sudo ufw allow 80,443/tcp)
sudo ufw allow OpenSSH && sudo ufw --force enable
# atualizações de segurança automáticas
sudo apt-get update && sudo apt-get install -y unattended-upgrades && sudo dpkg-reconfigure -f noninteractive unattended-upgrades
# só no tamanho mínimo (2 GB): swap de 2 GB
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile && echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

No Mac, ponha o host em `~/.ssh/config` (`Host medcheckin-vps`, `HostName <IP>`, `User deploy`). **Antes
de fechar a sessão antiga**, teste em outro terminal que `ssh medcheckin-vps` entra.

Atenção: porta publicada pelo Docker **passa por cima do ufw**. Na opção A o compose não publica
nenhuma porta. Na opção B só o Caddy publica a 80 e a 443, e é isso que se quer.

### 3.3 Docker

Use os mesmos comandos do DEPLOY-CASA, parte 2, passo 3: Docker Engine pelo repositório oficial, com
`docker-compose-plugin`. Depois rode `sudo usermod -aG docker deploy`, saia e entre de novo.

Confira com `docker run --rm hello-world`.

### 3.4 Código na mesma versão do PC

O banco restaurado precisa casar com as migrations do código. Por isso a VPS usa **o mesmo commit** do PC:

```bash
SHA=$(ssh medcheckin-wsl 'cd ~/medcheckin && git rev-parse HEAD')
ssh medcheckin-vps "git clone https://github.com/stivaldj/medcheckin-v2.git ~/medcheckin && cd ~/medcheckin && git checkout $SHA"
```

Se o repositório for privado, use uma deploy key só de leitura (GitHub, Settings, Deploy keys).

### 3.5 `.env.prod` sem exibir valores

Rode no Mac. O `scp -3` passa o arquivo do PC para a VPS sem que ele apareça na tela:

```bash
scp -3 medcheckin-wsl:medcheckin/.env.prod medcheckin-vps:medcheckin/.env.prod
ssh medcheckin-vps 'chmod 600 ~/medcheckin/.env.prod && sudo install -d -m 755 /srv/medcheckin-backups && sed -i "s#^BACKUP_HOST_DIR=.*#BACKUP_HOST_DIR=/srv/medcheckin-backups#" ~/medcheckin/.env.prod'
```

O arquivo tem estas variáveis (só os nomes):

- **Não mude:** `POSTGRES_PASSWORD`, `BACKUP_PASSPHRASE`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`,
  `VAPID_SUBJECT`, `APP_BASE_URL`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM`,
  `ALERT_EMAIL` (destino do alerta de backup atrasado),
  `DOMAIN` (`:80` na opção A), `TS_HOSTNAME` e `APP_VERSION`.
- **Muda:** `BACKUP_HOST_DIR` (feito no comando acima) e `TS_AUTHKEY`. A chave antiga era de uso único e
  já foi gasta. Gere uma nova em login.tailscale.com/admin/settings/keys (não reutilizável, não efêmera)
  e digite você mesmo com `ssh -t medcheckin-vps nano medcheckin/.env.prod`.

Confira sem mostrar valores, com a mesma checagem `for k in ...` do DEPLOY-CASA, parte 7.

> **Mesmas chaves VAPID e mesma `BACKUP_PASSPHRASE`, sempre.** Se a VAPID mudar, todas as inscrições de
> push morrem e cada respondente precisa reativar as notificações. Se a passphrase mudar, os backups
> antigos e o dump final do PC não abrem mais.

### 3.6 Build antecipado e backup fora da VPS

```bash
ssh medcheckin-vps
cd ~/medcheckin && echo "alias mc='docker compose -p medcheckin -f docker-compose.prod.yml -f docker-compose.casa.yml --env-file .env.prod'" >> ~/.bashrc && . ~/.bashrc
mc build                       # compila agora, fora da janela
```

O backup sai da VPS por Syncthing para o Mac, igual ao que acontece hoje:

```bash
sudo apt-get install -y syncthing && sudo systemctl enable --now syncthing@deploy
```

Abra a interface por túnel com `ssh -L 8384:localhost:8384 medcheckin-vps` e vá em <http://localhost:8384>.
Compartilhe `/srv/medcheckin-backups` com o Mac. No Mac, configure a pasta como **Receive Only** e com
versionamento **Staggered** (DEPLOY-CASA, parte 6). A alternativa é `BACKUP_RCLONE_REMOTE` (DEPLOY.md, passo 7).

### 3.7 Na janela: parar o PC e fazer o backup final

Primeiro anote as contagens por tabela do PC. Elas são agregadas e não mostram dado de paciente:

```bash
CONT="select string_agg(c.relname||'='||(xpath('/row/n/text()',query_to_xml(format('select count(*) as n from %I',c.relname),false,true,'')))[1]::text,' ' order by c.relname) from pg_class c join pg_namespace s on s.oid=c.relnamespace where s.nspname='public' and c.relkind='r'"
ssh medcheckin-wsl "cd ~/medcheckin && docker compose -p medcheckin -f docker-compose.prod.yml -f docker-compose.casa.yml --env-file .env.prod exec -T db psql -U medcheckin -d medcheckin -qAtc \"$CONT\"" > contagens-pc.txt
```

Depois, no PC (`ssh medcheckin-wsl`, com o alias `mc` do DEPLOY-CASA), siga esta ordem:

```bash
mc stop scheduler web          # 1) o scheduler para ANTES do dump: nunca dois schedulers no ar
mc exec backup /usr/local/bin/backup.sh   # 2) dump final: backup.ok e backup.uploads_ok
mc stop                        # 3) para tudo, inclusive o tailscale. Com restart: unless-stopped, continua parado se o PC reiniciar
```

Se o PC também for desligado de vez, desative a tarefa agendada `MedCheckin-WSL` no Windows.

No Mac, copie os quatro arquivos mais recentes do PC para a VPS. São eles: `medcheckin-*.dump.enc`,
`uploads-*.tar.enc` e os dois `.sha256`. Os arquivos estão cifrados.

```bash
# a pasta de backup do PC, lida do container (sem abrir o .env.prod)
D=$(ssh medcheckin-wsl "docker inspect medcheckin-backup-1 --format '{{range .Mounts}}{{if eq .Destination \"/backups\"}}{{.Source}}{{end}}{{end}}'")
for f in $(ssh medcheckin-wsl "cd $D && ls -1t medcheckin-*.dump.enc | head -1; ls -1t uploads-*.tar.enc | head -1"); do
  scp -3 "medcheckin-wsl:$D/$f" "medcheckin-wsl:$D/$f.sha256" medcheckin-vps:/tmp/
done
ssh medcheckin-vps 'sudo mv /tmp/medcheckin-*.dump.enc* /tmp/uploads-*.tar.enc* /srv/medcheckin-backups/'
```

### 3.8 Restore na VPS (banco + volume de uploads)

Use o formato e os comandos do RUNBOOK, "Restore de verdade". Rode na VPS, em `~/medcheckin`:

```bash
mc up -d db                     # só o banco; cria os volumes do projeto (pgdata, uploads...)
F=$(ls -1t /srv/medcheckin-backups/medcheckin-*.dump.enc | head -1); U=$(ls -1t /srv/medcheckin-backups/uploads-*.tar.enc | head -1)
# o .sha256 pode trazer só o hash (backups antigos) ou "<hash>  <arquivo>": compara só o hash
for X in "$F" "$U"; do [ "$(sha256sum "$X" | cut -d' ' -f1)" = "$(awk '{print $1; exit}' "$X.sha256")" ] || echo "SHA256 NÃO CONFERE: $X"; done
mc run --rm --no-deps --entrypoint sh -v medcheckin_uploads:/restore backup -c "
  apk add --no-cache openssl >/dev/null &&
  openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -in /backups/$(basename "$F") -out /tmp/r.dump -pass env:BACKUP_PASSPHRASE &&
  pg_restore --clean --if-exists --no-owner --no-acl -d medcheckin /tmp/r.dump && rm /tmp/r.dump &&
  openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -in /backups/$(basename "$U") -pass env:BACKUP_PASSPHRASE | tar -C /restore -xf - &&
  echo RESTORE OK"
mc up -d backup                 # só db + backup; web e scheduler continuam parados
mc exec backup sh -c 'apk add --no-cache openssl >/dev/null; /usr/local/bin/restore-drill.sh'
# esperado: RESTORE DRILL OK <hash> e RESTORE DRILL anexos OK, ou seja, o banco da VPS bate com o dump do PC
```

O restore drill compara o hash de conteúdo do dump do PC com o banco da VPS, tabela por tabela. Se der
`OK`, os dados chegaram inteiros.

### 3.9 Subir o resto

Antes de subir, siga a seção 4: na opção A, é ali que o hostname é liberado.

```bash
mc up -d                        # migrate (sem nada a aplicar: mesmo commit), web, scheduler, caddy, tailscale, backup
mc ps                           # tudo running/healthy; migrate exited (0)
```

## 4. Endereço público: duas opções

**(A) Recomendada para a migração: manter `https://medcheckin.<tailnet>.ts.net`.** A VPS usa o mesmo
`docker-compose.casa.yml`, com Funnel, sem porta aberta e sem domínio. O nome precisa estar livre na
tailnet. Se não estiver, a VPS entra como `medcheckin-1` e o endereço muda.

1. Com o tailscale do PC já parado (passo 3.7), vá em login.tailscale.com/admin/machines. Na máquina
   `medcheckin`, use **Edit machine name** para renomeá-la para `medcheckin-casa`, com o nome automático
   desligado. Não apague: ela é o rollback.
2. Rode o `mc up -d` (passo 3.9). A VPS entra com `TS_HOSTNAME=medcheckin` e recebe o mesmo nome e um
   certificado novo para ele.
3. Na máquina nova, clique em **Disable key expiry** (DEPLOY-CASA 4.5). Não copie o volume
   `tailscale_state` do PC: dois nós com a mesma identidade derrubam um ao outro.

**(B) Depois, se quiser: domínio próprio + Caddy** ([`DEPLOY.md`](DEPLOY.md)). Use só o
`docker-compose.prod.yml`, com `DOMAIN=app.seudominio.com.br`, `APP_BASE_URL=https://app.seudominio.com.br`,
DNS `A` apontando para o IP da VPS e as portas 80/443 liberadas no ufw e no grupo de segurança. Nessa
opção o backup vai para o volume `backups`, e a cópia fora da VPS depende de `BACKUP_RCLONE_REMOTE` ou de rsync.

> **Trocar a origem (`APP_BASE_URL`) quebra o que já está com os pacientes:**
>
> - **convites já enviados** apontam para o endereço antigo;
> - **o PWA instalado** e o service worker ficam presos à origem antiga. O ícone na tela do celular
>   continua abrindo o `.ts.net`;
> - **as inscrições de Web Push** são por origem. As inscrições do `.ts.net` não valem no domínio novo,
>   e os lembretes param de chegar;
> - um `APP_BASE_URL` diferente do endereço real dá `403 forbidden_origin` (RUNBOOK).
>
> Por isso: migre com **(A)**, sem trocar nada que o paciente veja. Trocar de origem é um projeto à
> parte. Ele exige o domínio no ar, o envio de um **novo convite a cada respondente** ("Novo link" na
> página do paciente), a reinstalação do PWA, a reativação das notificações e a conferência, uma por
> uma, da coluna Push em Configurações. Em qualquer caso, mantenha as **mesmas chaves VAPID** e a mesma
> **`BACKUP_PASSPHRASE`**.

## 5. Janela e tempo estimado

- **Horário:** escolha um período **sem check-ins nem alarmes agendados**. Confira os horários na
  `/hoje` e nos esquemas dos pacientes. Fuja também do backup das 03:15 UTC (00:15 em Brasília). De
  manhã cedo, num dia útil, costuma ser bom. Avise a médica antes.
- **Antes da janela** (sem afetar o app, 1 a 2 h): passos 3.1 a 3.6.
- **Fora do ar** (cerca de **30 a 45 min**): parar o PC e fazer o dump (5 min), copiar (2 min), restaurar
  e rodar o drill (5 min), trocar o nome no Tailscale e subir (5 a 10 min), verificar (10 a 15 min).
- **Regra fixa:** o scheduler do PC para **antes** do dump final. Os dois nunca ficam no ar ao mesmo
  tempo, para não haver lembrete duplicado nem dados divergindo.

## 6. Verificação pós-migração

Faça pelo celular, no 4G:

- [ ] `https://medcheckin.<tailnet>.ts.net/api/health` → **200** `{"ok":true,"db":"up","scheduler":{"stale":false}}`
- [ ] Contagens iguais às do PC. Rode o comando `CONT` do passo 3.7 apontando para `medcheckin-vps`
      (`mc exec -T db psql ...`), grave em `contagens-vps.txt` e confira que `diff contagens-pc.txt contagens-vps.txt` não mostra nada
- [ ] Médica faz login (o e-mail chega); `/hoje` mostra "Scheduler ativo"
- [ ] Um respondente real (ou o seu PWA de teste) recebe o próximo lembrete **sem reinstalar nada**
- [ ] Backup na VPS: `mc exec backup /usr/local/bin/backup.sh` → `backup.ok` e `backup.uploads_ok`. Os
      arquivos chegam ao Mac pelo Syncthing. Depois, `restore-drill.sh` → `RESTORE DRILL OK`
- [ ] Alerta de backup: `mc logs scheduler | grep backupWatch` mostra `to_set:true` e `mailer:true`;
      o backup de amanhã cedo aparece no Mac. Mantenha o restore drill mensal (RUNBOOK)
- [ ] Uptime: o UptimeRobot continua na mesma URL. **Prove o aviso:** `mc stop web`, espere o e-mail e
      rode `mc start web`. Se usar `scripts/uptime-check.mjs`, rode também `--selftest` (DEPLOY.md, passo 9)
- [ ] Reinício: `sudo reboot` na VPS. Em 2 min o health volta a 200, sem ninguém fazer nada

Deixe o PC parado, com os dados intactos, por **pelo menos 7 dias**. Ele é o rollback.

## 7. Rollback

Volte ao PC se a VPS falhar na verificação ou nos primeiros dias:

1. **Na VPS:** `mc stop scheduler web`. Se a VPS já recebeu dados reais (check-ins, respostas, anexos),
   rode `mc exec backup /usr/local/bin/backup.sh` **antes** de seguir. Depois rode `mc stop`.
2. **Tailscale:** renomeie a máquina da VPS para `medcheckin-vps` e a do PC de volta para `medcheckin`.
3. **Dados gerados na VPS nesse intervalo.** Não junte dois bancos. Quem teve dado novo por último é a
   origem, e a cópia vai inteira num sentido só. Se a VPS recebeu algo, faça os passos 3.7 e 3.8 ao
   contrário: copie o dump e o tar da VPS para o `BACKUP_HOST_DIR` do PC (`scp -3`), restaure no PC com
   os mesmos comandos e rode o restore drill. Se a VPS não recebeu nada, o PC já está certo como parou.
4. **No PC:** `mc up -d`. Confira o health, `stale:false` e as contagens, como na seção 6.

O endereço, as chaves VAPID e a passphrase são os mesmos nos dois lados. Por isso convites, PWA e push
continuam funcionando depois do rollback, como funcionaram na ida.
