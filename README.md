# VPS Monitor

Central de observabilidade Linux self-hosted. O Infrastructure Intelligence Studio reúne recursos Linux, histórico HTTP, alertas, incidentes, planejamento de capacidade e relatórios em PT-BR. A coleta continua em segundo plano com SQLite local.

## Comece pela demonstração

Com Node.js 24 LTS atualizado e npm:

```bash
npm ci
npm run demo
```

Abra [127.0.0.1:4173](http://127.0.0.1:4173). A demonstração usa dados fictícios, SQLite em memória e nenhuma verificação de rede. O painel identifica o ambiente em todas as telas.

## Monitore seu Linux

```bash
cp .env.example .env
cp monitor.example.json monitor.json
npm ci
npm run build
npm run admin -- operador
npm start
```

Abra [127.0.0.1:4310](http://127.0.0.1:4310) e use a conta criada no terminal. Para uma VPS, mantenha o bind local e acesse pelo túnel SSH ou pelo proxy HTTPS. A [instalação Linux](docs/instalacao.md) cobre systemd, Nginx e a configuração de coleta.

- [Métricas, histórico e incidentes](docs/metricas.md)
- [Backup e recuperação](docs/recuperacao.md)
- [Validação, medidas e limitações](docs/validacao.md)
- [Relatório VM-01](docs/VM-01.md)
- [Segurança da V2](docs/SEGURANCA-V2.md)
- [Benchmarks V1/V2](docs/BENCHMARK-V2.md)
- [Checkpoint da implementação](docs/IMPLEMENTATION-STATUS.md)
- [Backlog da V3](docs/BACKLOG-V3.md)
- [Como contribuir](CONTRIBUTING.md)
- [Como reportar um problema de segurança](SECURITY.md)

O frontend usa React, TypeScript, Vite, CSS nativo, SVG e Lucide. O servidor usa Fastify e `node:sqlite`. A integração local com Netdata é opcional. A licença do projeto é [MIT](LICENSE).
