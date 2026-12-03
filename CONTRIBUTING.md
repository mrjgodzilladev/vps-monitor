# Contribuição

Use Linux e Node.js 24 LTS atualizado. A matriz do projeto também inclui Node.js 26.

```bash
npm ci
npm run check
npm test
npm run build
npm run test:e2e
npm audit --audit-level=high
```

O E2E requer Chromium e ChromeDriver da mesma versão. Use `CHROMIUM_BIN` e `CHROMEDRIVER_BIN` para selecionar binários. Com `VPS_SCREENSHOTS=1 npm run test:e2e`, a suíte grava capturas da demonstração em `docs/screenshots` em quatro dimensões.

O servidor fica em `apps/server`, a interface em `apps/web`, e os formatos compartilhados em `packages/shared`. Prefira mudanças pequenas, fixtures determinísticas e testes que funcionem sem a VPS. Use dados fictícios nas capturas e nas contribuições. Relate problemas de segurança pelo procedimento de [SECURITY.md](SECURITY.md).
