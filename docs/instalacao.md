# Instalação nativa no Linux

Use a versão corrigida mais recente da linha Node.js 24 LTS. Confira `node --version` e o caminho de `command -v node`. O Node.js embute o SQLite usado pelo aplicativo. Compile em uma conta comum com `npm ci && npm run build`.

## Configuração de coleta

Copie `monitor.example.json` para `monitor.json`. Este arquivo é controlado pelo operador. As mudanças entram em vigor após reiniciar o processo.

```json
{
  "mounts": ["/", "/srv"],
  "interfaces": ["eth0"],
  "services": [
    {"id": "site", "url": "https://www.example.org/health"},
    {"id": "gateway-local", "url": "http://127.0.0.1:8080/ready", "port": 8080, "privateIp": "127.0.0.1"}
  ],
  "netdata": {"url": "http://127.0.0.1:19999", "port": 19999, "privateIp": "127.0.0.1"}
}
```

Use as montagens exatas da VPS e os nomes das interfaces que devem aparecer. A configuração aceita até 8 montagens, 8 interfaces e 16 endpoints. Os checks usam `HEAD`, aceitam 2xx como sucesso, expiram em 4,5 s e executam até quatro por vez. As portas padrão são 80 e 443. Autorize uma porta diferente no campo `port`. Um endereço privado ou de loopback exige `privateIp` com o IP exato. A resolução é validada integralmente a cada check, e a conexão reutiliza um IP já validado com Host e verificação TLS originais.

Habilite `netdata` só se o Agent já estiver acessível por uma interface privada. O adaptador consulta `/api/v1/charts` e `/api/v1/data` e lê até 12 gráficos de CPU ou RAM dos contextos suportados. A RAM corresponde à dimensão `ram` de `cgroup.mem_usage`. A CPU soma as dimensões do contexto `cgroup.cpu` na unidade que o Agent informa. A seção de Containers distingue integração desativada, indisponível e catálogo vazio. Os gráficos de cgroup podem representar outros grupos Linux conforme a configuração do Agent.

## systemd

Coloque os arquivos da aplicação em `/opt/vps-monitor`. Deixe o código, o frontend compilado e as dependências pertencentes ao administrador e legíveis pelo usuário dedicado. Execute `npm ci --omit=dev --ignore-scripts` depois do build para instalar apenas as dependências do servidor. Use os comandos abaixo em um ambiente em que a conta e os diretórios ainda precisam ser criados.

```bash
sudo useradd --system --user-group --no-create-home --shell /usr/sbin/nologin vps-monitor
sudo install -d -m 0750 -o root -g vps-monitor /etc/vps-monitor
sudo install -d -m 0700 -o vps-monitor -g vps-monitor /var/lib/vps-monitor
sudo install -m 0640 -o root -g vps-monitor monitor.example.json /etc/vps-monitor/monitor.json
sudo install -m 0644 deploy/systemd/vps-monitor.service /etc/systemd/system/
sudoedit /etc/vps-monitor/environment
```

Conteúdo para acesso inicial por túnel:

```dotenv
VPS_PORT=4310
VPS_ORIGIN=http://127.0.0.1:4310
VPS_DB=/var/lib/vps-monitor/monitor.sqlite
VPS_CONFIG=/etc/vps-monitor/monitor.json
```

Deixe o arquivo de ambiente legível pela conta de serviço para o uso do CLI. Ajuste o caminho do Node no unit e nos comandos abaixo se ele estiver instalado fora de `/usr/bin`. A conta de serviço não precisa de sudo, acesso ao Docker ou diretórios pessoais. Se uma montagem autorizada estiver em uma área privada ocultada pelo systemd, use um ponto de montagem dedicado acessível à conta.

```bash
sudo chown root:vps-monitor /etc/vps-monitor/environment
sudo chmod 0640 /etc/vps-monitor/environment
cd /opt/vps-monitor
sudo -u vps-monitor /usr/bin/node --env-file=/etc/vps-monitor/environment apps/server/admin.ts operador
sudo systemctl daemon-reload
sudo systemctl enable --now vps-monitor
sudo systemctl status vps-monitor
```

Repita o comando do CLI para trocar a senha ou o nome e revogar as sessões. O terminal oculta a senha durante a digitação. A unidade usa diretório de estado dedicado, sem capabilities, e preserva a leitura de `/proc` e dos pontos de montagem permitidos.

## Acesso remoto

Para a primeira conexão:

```bash
ssh -N -L 4310:127.0.0.1:4310 seu-usuario@seu-servidor
```

Abra `http://127.0.0.1:4310` no computador local. Para HTTPS, adapte [o exemplo do Nginx](../deploy/nginx/vps-monitor.conf), configure o certificado e defina `VPS_ORIGIN=https://monitor.seu-dominio`. Valide com `sudo nginx -t` antes de recarregar o Nginx e reiniciar o monitor. O cookie passa a exigir HTTPS. Em Cloudflare, use TLS completo com verificação do certificado da origem (Full strict) e desative cache para as rotas da aplicação. Recomenda-se restringir o hostname a administradores ou usar acesso privado. O backend aplica o limite por IP do socket. Atrás do Nginx, os clientes compartilham esse limite.

A instalação documentada é nativa. Quando executado sob isolamento, o coletor informa o escopo visível ao processo e, quando observável, o limite de memória do processo. As métricas de `/proc` podem representar um escopo mais amplo. A configuração e o planejamento devem considerar esse limite separadamente.

## Atualização da V1

Antes da primeira inicialização com a V2, faça um backup com `npm run backup -- CAMINHO-DO-BACKUP` usando a configuração da V1. A V2 migra o SQLite para o esquema 2 transacionalmente. Para voltar à V1, use o backup anterior à migração em um arquivo novo, conforme [recuperação](recuperacao.md).

## CachyOS e outros Linux

Com Node.js 24 ou 26 e npm já disponíveis, a demonstração dispensa instalação de serviços e permissões administrativas.

```bash
node --version
npm ci --ignore-scripts
npm run check
npm test
npm run demo
```

Para a execução autenticada, use a sequência de configuração e criação de conta do README. Para reproduzir o teste e as capturas usando Chromium e ChromeDriver já instalados:

```bash
npm run build
VPS_SCREENSHOTS=1 CHROMIUM_BIN=/usr/bin/chromium CHROMEDRIVER_BIN=/usr/bin/chromedriver npm run test:e2e
```

`retentionDays` aceita inteiros de 1 a 30. `rules` pode configurar as chaves `cpu`, `memory`, `swap` e `disk`. Exemplo de regra superior para CPU:

```json
{
  "retentionDays": 14,
  "rules": {
    "cpu": { "direction": "upper", "warning": 75, "critical": 90, "durationMs": 30000, "hysteresis": 5 }
  }
}
```

Use `lower` para condições abaixo dos limites, com valor crítico inferior ao de atenção. Configurar uma regra de disco aplica os mesmos limites às montagens selecionadas.
