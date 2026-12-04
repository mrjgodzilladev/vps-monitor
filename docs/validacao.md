# Validação local

## V2

A suíte Node passou com 25 testes usando fixtures e bind local autorizado. O Chromium validou login, navegação inclusive com Tab e Enter, gráfico, histórico HTTP paginado e salvamento de cenários. As [capturas](screenshots) representam o modo demonstração em quatro larguras. A inspeção de contraste dos temas é automatizada. Validação assistiva completa e Node 24 ficam pendentes. As evidências de segurança e desempenho estão em [SEGURANCA-V2.md](SEGURANCA-V2.md) e [BENCHMARK-V2.md](BENCHMARK-V2.md).

### VM-02 — referência WebDriver durante a troca da janela do gráfico

Na versão 0.2.0, a linha 110 original clicava no `<summary>` de “Ver dados do gráfico” após selecionar 6 h. A linha 62 propagava a resposta do WebDriver para o comando Element Click. A espera pelo rótulo de 6 h podia terminar com o gráfico anterior ainda montado. O efeito de mudança de janela limpa os dados e desmonta o gráfico e seu `<summary>` até a resposta da API. Se essa transição ocorrer entre Find Element e Element Click, a referência do nó anterior expira. O polling continua ativo. A troca de janela explica diretamente a desmontagem, e o erro reportado indica instabilidade de sincronização do teste. [WebDriver — Element Click](https://www.w3.org/TR/webdriver2/#element-click)

O E2E agora localiza o controle do painel no estado esperado e aguarda a tabela visível após abrir e o estado fechado após fechar. Apenas esses cliques têm até três tentativas, com nova localização exclusivamente após `stale element reference`. Outros erros propagam imediatamente. Login, logout e salvamento continuam com um único clique. As verificações existentes foram preservadas.

Em CachyOS com Node.js 26.13.1 e Chromium/ChromeDriver 158.0.8127.107, cinco chamadas consecutivas a `npm run test:e2e` passaram:

| Execução | Resultado | Duração do teste |
| --- | --- | ---: |
| 1 | 1/1 | 3,003 s |
| 2 | 1/1 | 3,379 s |
| 3 | 1/1 | 3,139 s |
| 4 | 1/1 | 3,155 s |
| 5 | 1/1 | 3,035 s |

`npm run check` e `npm run build` passaram. `npm test` passou com 25/25 testes, sem pulos. `npm audit` retornou zero vulnerabilidades.

## Registro histórico da versão 0.1.0

O workspace executou Node.js 26.13.1, npm 12.2.3 e Linux CachyOS. A versão recomendada para produção é a linha 24 LTS atualizada. A matriz do GitHub Actions cobre as duas linhas.

| Verificação | Resultado no workspace |
| --- | --- |
| Instalação limpa | `npm ci` passou com o cache npm local em modo offline. |
| TypeScript e build | `npm run check` e `npm run build` passaram. |
| Node Test | 17 testes passaram. O teste HTTP real foi pulado porque o sandbox recusou o bind TCP. |
| CLI administrativo | Criação interativa com senha oculta, backup e restauração concluídos em bancos temporários com modo 0600. |
| Demonstração | Dados fictícios, incidentes e isolamento verificados por injeção Fastify. O build concluiu com `npm run demo`, e o sandbox bloqueou o bind do servidor. |
| Chromium | `npm run test:e2e` parou no bind TCP. Um teste direto do Chromium também falhou por restrições de socket. Capturas e inspeção visual em quatro dimensões ficam pendentes. |
| Node 24 | Binário ausente no workspace e inacessível via rede. O job da matriz ficou preparado, sem execução local. |
| npm audit | A consulta ao registro falhou com `EAI_AGAIN`. O resultado de advisories do lockfile permanece pendente. |
| systemd, Nginx, Netdata | O sandbox bloqueou `systemd-analyze verify` ao configurar opções de socket. Nginx e um Agent Netdata real não foram executados. O adaptador foi validado com respostas determinísticas. |
| Contraste | Teste automatizado passou para os pares de texto, estados, foco e gráficos nos temas claro e escuro. A conformidade WCAG 2.2 AA completa ainda depende de validação no navegador e com tecnologia assistiva. |

A suíte Node testa fixtures de `/proc`, leituras reais do Linux, deltas de CPU e rede, ausência de dados, retenção, média ponderada, alertas, política de destinos, sessões, CSRF, limites de tentativas, parâmetros SQL, backup, restauração, adaptador Netdata e desligamento. O E2E preparado cobre login, logout, navegação, detalhes de gráfico, incidentes, preferências, temas e largura em desktop, notebook, tablet e celular.

## Medidas locais

| Medida | Resultado |
| --- | ---: |
| JavaScript gzip | 80,40 kB |
| CSS gzip | 3,27 kB |
| JavaScript e CSS gzip | 83,67 kB |
| RSS em repouso | 106,45 MiB |
| CPU média em repouso | 0,033% de um núcleo |
| API `/api/state` p95 | 0,215 ms |
| API `/api/history?range=1h` p95 | 0,895 ms |
| SQLite e WAL no benchmark | 45.056 e 61.832 bytes |

`npm run bench` usa um banco temporário, inicia o app com coleta Linux, espera 1 s e mede CPU do processo e RSS por uma janela de cerca de 15 s com intervalo de coleta de 5 s. Depois, aquece cada consulta com 20 chamadas e mede p95 de 100 chamadas autenticadas em sequência com Fastify inject. O histórico de uma hora usa buckets de teste, enquanto o snapshot usa leitura Linux. O cenário tem zero endpoints e nenhum Agent Netdata. Os números de latência excluem socket, TLS, proxy e carga concorrente. O SQLite medido corresponde a um banco de teste pequeno. O tamanho de um banco retido em produção depende da configuração.

## Revisão de segurança e dependências

Foram revisados o limite de privilégio do serviço, a autenticação, o caminho dos dados da API, os controles de destinos HTTP, a resolução DNS, os limites do cliente, as sessões e a restauração. Os testes de política cobrem rejeição de endereços de infraestrutura, destinos privados sem autorização e respostas DNS que misturam redes permitidas e restritas. O teste de rede real deve ser repetido fora do sandbox.

Em produção o Node importa Fastify 5.12.8 e ipaddr.js 2.5.0. React 19.3.1, React DOM 19.3.1, Lucide React 0.468.0, Vite 6.4.6 e TypeScript 5.9.3 participam da compilação. O lockfile tem 122 entradas, incluindo 48 do servidor e 53 opcionais de plataforma. A inspeção local verificou URLs do registro e integridade declarada no lockfile. A instalação com `--ignore-scripts` preservou o build Linux. O Vite participa apenas do build e a versão pinada consta entre as corrigidas para o advisory GHSA-p4f5-76q4-ffq7. [Advisory oficial do Vite](https://github.com/vitejs/vite/security/advisories/GHSA-p4f5-76q4-ffq7)

A execução do coletor da skill Trail of Bits de supply chain terminou com o seguinte resultado:

```text
error: this run cannot be reported: no Tier A criterion was assessable for any dependency, so this run measured nothing; every source was unavailable
```

A revisão de autenticação e entradas seguiu a skill Security Review do ECC. Dashboard Design orientou a interface e Open Sourcing orientou a distribuição. As skills Impeccable, Emil Kowalski, Garden e Cloudflare Security Audit não apareceram no catálogo inspecionado.

## Antes de usar na VPS

Rode os comandos do [guia de contribuição](../CONTRIBUTING.md) em Linux com rede, Node.js 24 e Chromium com ChromeDriver. Confira a instalação systemd e Nginx em um host de teste e a seleção de montagens, interfaces e endpoints do ambiente. A versão cobre uma conta administrativa e configuração de coleta por arquivo. O modo demonstração é identificado na interface, descarta o banco ao sair e funciona com fixtures em vez de sondas. O escopo de instalação é nativo.

## Referências técnicas

- [SQLite do Node.js 24](https://nodejs.org/download/release/latest-v24.x/docs/api/sqlite.html)
- [Fastify 5](https://fastify.dev/docs/latest/Reference/Server/)
- [Vite](https://vite.dev/guide/)
- [Consultas no Agent Netdata](https://github.com/netdata/netdata/blob/master/src/web/api/queries/README.md)
- [systemd.exec](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html)
- [Proxy HTTP do Nginx](https://nginx.org/en/docs/http/ngx_http_proxy_module.html)
- [TLS Full (strict) no Cloudflare](https://developers.cloudflare.com/ssl/origin-configuration/ssl-modes/full-strict/)
- [WCAG 2.2](https://www.w3.org/TR/WCAG22/)
- [Licenças dos componentes do frontend](licencas.md)
