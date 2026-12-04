# Revisão de segurança da V2

| Fronteira | Controle observado |
| --- | --- |
| Escuta e autorização | Bind padrão em loopback, sessão administrativa obrigatória na operação autenticada, cookie HttpOnly e SameSite Strict, Secure para origem HTTPS. |
| Escritas | Origem exata, token CSRF, limite de corpo e esquemas Fastify. Cenários e notas limitados e persistidos com parâmetros SQL. |
| Destinos | Cadastro no arquivo local do operador. HEAD, protocolos HTTP/HTTPS, portas padrão ou explicitamente autorizadas, resolução completa e pino de IP. IP privado ou loopback exige correspondência exata. Host/SNI e validação TLS seguem o nome original. |
| Respostas de sondas | Redirecionamentos ficam como respostas observadas. Timeout inclui DNS e HTTP. Cabeçalhos limitados e integração Netdata com corpo limitado. |
| Exibição e exportação | React escapa texto, CSP restringe scripts e conteúdo, exportações como anexo e células CSV neutralizam iniciais de fórmula. As exportações limitam a janela e omitem URLs, endereços e anotações. |
| Banco | SQLite local com WAL, esquemas versionados, limites de página e retenção. O backup é validado, e a restauração revoga sessões. |
| CI | Ações com SHA fixo, permissão de leitura e checkout sem persistir credenciais. |

A fixture HTTP local validou HEAD, redirecionamentos e limite de corpo. Fixtures DNS cobrem respostas mistas e bloqueio de endereços de infraestrutura. As rotas autenticadas e ações passaram por testes locais de sessão, origem, CSRF e revogação. O registro npm reportou zero vulnerabilidades conhecidas para as dependências instaladas no momento da consulta.

A leitura de metadados TLS usa o socket já validado. A expiração de certificado em uma integração TLS real, as configurações de proxy externas e a CI remota ficaram sem verificação. A política de destino depende também do roteamento local controlado pelo operador. O painel de segurança mostra a configuração aplicada sem calcular uma nota de segurança.
