# Backup e recuperação

Use o CLI de manutenção com a mesma identidade e configuração do processo de produção. Proteja as cópias com permissões restritas e armazene-as fora do diretório publicado. O backup inclui a conta administrativa, metadados de sessão e histórico.

Exemplo local:

```bash
npm run backup -- ./backup/monitor-2026-12-02.sqlite
npm run restore -- ./backup/monitor-2026-12-02.sqlite ./data/recuperado.sqlite
```

Para a instalação systemd, execute `apps/server/maintenance.ts` com Node, `--env-file=/etc/vps-monitor/environment` e os argumentos equivalentes `backup DESTINO` ou `restore BACKUP BANCO_NOVO` como o usuário do serviço. Ofereça um diretório gravável para o backup. O SQLite Online Backup API produz uma cópia consistente com o serviço ativo. O CLI verifica identidade, versão e integridade, e cria o arquivo final sem sobrescrever o destino.

Restaure somente backups confiáveis. A restauração cria um banco separado e revoga as sessões nele. Para ativá-lo, pare o serviço, aponte `VPS_DB` para o banco novo, confira a propriedade e as permissões e inicie o serviço. Conserve o banco anterior e a configuração para reverter. Se o backup é anterior à última troca de senha, redefina a conta antes de reabrir o acesso.

## WAL e uso de disco

A produção usa WAL e sincronização NORMAL. O SQLite coordena leitores e escritores. Um desligamento abrupto do sistema pode perder transações recentes. O arquivo `-wal` pode conter transações já confirmadas que ainda não chegaram ao arquivo principal. Use o CLI para copiar um banco ativo. Deixe os arquivos `-wal` e `-shm` junto ao banco para recuperação automática pelo SQLite.

O limite de retenção depende de 7 dias de pontos detalhados, 30 dias de pontos agregados, 30 dias de checks e incidentes resolvidos, e do número de origens. Cada série contínua armazena até cerca de 18.720 pontos somando as duas resoluções, mais até um dia antes da próxima limpeza. Cada endpoint contínuo gera cerca de 86.400 checks em 30 dias. O espaço liberado pelo SQLite é reutilizado. O arquivo pode manter seu tamanho máximo anterior após limpar linhas. Monitore o arquivo principal e o WAL juntos. Se precisar compactar, desligue o serviço, faça backup e faça a manutenção offline.
