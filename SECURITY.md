# Segurança

A versão 0.1.x é a linha suportada. Para relatar uma vulnerabilidade, use o recurso privado **Report a vulnerability** do repositório quando disponível. Inclua a versão, o comportamento observado e as condições relevantes. Remova credenciais, bancos, cabeçalhos de sessão, endereços internos e logs sensíveis antes de compartilhar.

- O processo escuta em IPv4 loopback. Use túnel SSH ou HTTPS com proxy reverso e uma origem canônica.
- A conta é criada e redefinida pelo CLI. O banco guarda scrypt com salt individual, tokens de sessão em hash e dados de expiração.
- As sessões vencem após 30 minutos sem interação registrada ou 8 horas após o login. O polling passivo não renova. Origem exata e token CSRF protegem a sessão em operações de escrita. O login exige a origem exata.
- Somente o arquivo local autoriza destinos de rede. Verificações usam portas controladas, resolução validada, conexões sem redirecionamento e TLS com verificação normal. O frontend recebe o resultado e o identificador configurado.
- O proxy deve encaminhar a aplicação apenas pelo hostname escolhido. A aplicação usa o IP do socket para rate limiting.
- Guarde o banco e os backups em diretórios privados. O frontend e o backend não enviam telemetria.

A revisão e os limites da validação estão em [docs/validacao.md](docs/validacao.md).
