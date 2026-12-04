# Implementação V2

## Onda 1 — Baseline e VM-01

- Branch `feature/vps-monitor-v2` criada sobre `1a99cad41d1fdd9152d7dda6340ecf13e332286f`, com árvore inicial limpa.
- V1 confirmada em `collector.ts`, `probe.ts`, `store.ts`, `auth.ts`, nas rotas Fastify e na interface React. Instalação, proxy e backup/restore existentes. CI usa SHAs fixos, leitura de conteúdo e não persiste credenciais.
- Node 26.13.1. V1 passou na checagem e no build. Testes 17/18, com um teste HTTP dispensado por restrição de bind. JS/CSS inicial 83,67 kB gzip.
- `VPS_BENCH_IDLE_MS=5000 npm run bench`, sem serviços e em SQLite temporário. RSS 107,48 MiB, CPU ociosa 0,032% de um núcleo, p95 de estado 0,227 ms e de histórico 1 h 0,696 ms. SQLite 45.056 B, WAL 53.592 B. O benchmark inicial usa leituras Linux locais. PSS, event loop e crescimento prolongado ficaram sem medição na V1.
- VM-01 corrigido com paginação por cursor e agregados limitados. Arquivos `store.ts`, `app.ts`, `model.ts`, `main.tsx`, `tests/service-history.test.ts` e `docs/VM-01.md`.
- Próximo passo. Isolar o coletor para testes determinísticos e publicar a qualidade e a procedência das amostras.

## Onda 2 — Coleta e histórico

- `collector.ts`, `app.ts`, `store.ts` e `model.ts` distinguem escopo de coleta, iowait, steal, memória disponível, cache, pressão PSI, contadores e taxas de disco e rede. Coleta Linux usa timeout de leitura e preserva resultados parciais. Sondas são canceladas ao fechar. O histórico retorna min/média/máx. e cobertura de baldes.
- Ajuste de cadência. Recursos mantêm 5 s para preservar o contrato V1 e a resolução dos alertas. HTTP mantém 30 s, com até quatro sondas simultâneas. Uso de CPU por cgroup e percentis brutos ficam para V3.
- Testes existentes de primeira amostra, regressão, retenção e agregação, mais testes de I/O e de cancelamento. Próximo passo realizado na onda 3.

## Onda 3 — Serviços, alertas e incidentes

- `probe.ts`, `alerts.ts`, `config.ts`, `studio.ts` e `store.ts` implementam observação de expiração TLS, estados operacionais, latência sustentada, regras superiores e inferiores, reconhecimento, silêncio e notas. Alerta ativo é a condição de um incidente em aberto, com a mesma identidade para evitar divergência.
- O teste integrado confirmou latência, escalonamento, reconhecimento, recuperação e reinício com SQLite em disco temporário. Próximo passo realizado na onda 4.

## Onda 4 — Planejamento, sistema, relatórios e segurança

- `studio.ts` calcula folgas com reserva e consumo informados, persiste cenários e exporta Markdown, CSV e JSON de 24 h. `app.ts` publica inventário observável e política de acesso. Relatórios agregam CPU/RAM, cobertura de serviços e incidentes.
- `tests/studio.test.ts` valida exportação limitada, proteção de CSV e preservação da migração. O cenário de projeção temporal de disco e HTML estático ficam fora desta entrega. Próximo passo realizado na onda 5.

## Onda 5 — Interface, persistência e performance

- `main.tsx` e `style.css` aplicam a paleta Deep Infrastructure, Mineral White e Amber Signal, com navegação por teclado, estados textuais e suporte a movimento reduzido. `store.ts` migra a V1, limpa registros em lotes e limita o tamanho nominal em páginas.
- `scripts/bench.ts` e `scripts/storage-bench.ts` reproduzem latência, RSS/PSS, CPU, event loop e crescimento acelerado. RSS da V2 de 108,85 MiB, PSS de 71,50 MiB e JS/CSS de 87,25 kB gzip. Valores e limitações em [BENCHMARK-V2.md](BENCHMARK-V2.md). Próximo passo realizado na onda 6.

## Onda 6 — Entrega e verificação

- TypeScript, build e 25/25 testes Node aprovados localmente. Chromium aprovou a navegação e a operação em demonstração. npm audit retornou zero vulnerabilidades no registro.
- Cenário integrado com relógio e respostas HTTP determinísticos, suíte de sonda real em loopback, teste Chromium de navegação e operações, capturas em quatro larguras e auditoria npm. Executado em Node 26.13.1. CI remota, Node 24 nesta máquina, Docker, proxy externo e TLS real não foram verificados.
- Perspectivas consideradas no desenho. Hospedagem, Linux, infraestrutura e DevOps priorizaram operação local e custos previsíveis. SRE, SaaS e QA priorizaram cobertura, estado desconhecido e recuperação. Engenharia de software, backend e manutenção open-source escolheram módulos dentro do monólito e migração reversível por backup. Frontend, product design e web design escolheram hierarquia por evidência e estados textuais. Segurança manteve a aprovação de destinos no arquivo do operador. Performance preservou agregação e recortes. O trade-off foi manter instalação simples e restringir operações com maior custo ou exposição.
- Dashboard Design orientou a hierarquia e a revisão em capturas. As referências de observabilidade orientaram séries com lacunas, retenção por resolução e detalhes por serviço. Sem instalação de skills, ferramentas externas ou dependências.
- Arquivos de entrega. `README.md`, `CHANGELOG.md`, `docs/instalacao.md`, `docs/metricas.md`, relatórios VM-01, segurança e benchmarks, backlog V3, capturas e ZIP.
- Versão sugerida `0.2.0` para a segunda geração antes de 1.0. Nome do repositório `vps-monitor`. Descrição sugerida “Estúdio local de observabilidade Linux, disponibilidade HTTP, incidentes e capacidade.” Commit sugerido `feat: deliver VPS Monitor V2 infrastructure studio`.
- Próximo passo exato. Revisar o ZIP entregue e, após autorização, decidir o commit na branch de trabalho.

## VM-02 — Validação da versão 0.2.0

- Corrigida a corrida entre Find Element e Element Click ao abrir os detalhes do gráfico depois de mudar para 6 h. O teste localiza o controle pelo estado, verifica abertura e fechamento e permite nova localização apenas quando o WebDriver sinaliza referência expirada. O código de produção e a cadência de polling foram preservados.
- Cinco E2E consecutivos passaram em CachyOS, Node 26.13.1, Chromium/ChromeDriver 158.0.8127.107. Checagem, build e 25/25 testes Node passaram. Auditoria npm retornou zero vulnerabilidades. Tempos individuais e diagnóstico registrados em [validação local](validacao.md#vm-02--referência-webdriver-durante-a-troca-da-janela-do-gráfico).
- Arquivos alterados nesta intervenção. `tests/browser.e2e.ts`, `docs/validacao.md`, este checkpoint e `CHANGELOG.md`. O título passou a 0.2.0 e o histórico de 0.1.0 foi preservado.
