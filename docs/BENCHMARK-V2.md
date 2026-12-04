# Benchmark V1/V2

Node.js 26.13.1, Fastify injetado no processo e SQLite temporário. A comparação direta usa zero serviços, uma janela ociosa de 5 s e consultas repetidas com aquecimento. PSS vem de `/proc/self/smaps_rollup`. O atraso do event loop é observado por timer de 10 ms. A instrumentação adicional da V2 e a duração curta limitam a leitura da comparação de CPU.

| Medida | V1 | V2 |
| --- | ---: | ---: |
| RSS em repouso | 107,48 MiB | 108,85 MiB |
| PSS em repouso | — | 71,50 MiB |
| CPU em repouso, fração percentual de um núcleo | 0,032% | 0,175% |
| Estado p95 | 0,227 ms | 0,222 ms |
| Histórico 1 h p95 | 0,696 ms | 0,735 ms |
| SQLite após carga do benchmark | 45.056 B | 65.536 B |
| WAL após carga do benchmark | 53.592 B | 53.592 B |
| JS + CSS inicial, gzip | 83,67 kB | 87,25 kB |

O HTML inicial somou 0,30 kB gzip em ambas as versões. A V2 não gerou assets assíncronos no build medido.

As medições das fixtures usam leituras de `tests/fixtures/proc` e sondas em memória. A semeadura de um dia acelera o benchmark de consultas. Com 16 serviços, o p50/p95 do detalhe HTTP foi 1,109/1,501 ms, e o do relatório 15,637/17,352 ms. O pico de atraso do event loop incluiu a semeadura e a sequência de requisições injetadas. Os arquivos JSON guardam os dados de 0, 4 e 16 serviços.

A carga comprimida de 30 dias inseriu 1.382.400 verificações HTTP e 599.040 agregados para 32 séries, respeitando as resoluções retidas nos últimos sete dias. O banco chegou a 102.113.280 bytes e o WAL a 8.767.392 bytes após o checkpoint. Esta medição reduz 30 dias a inserções em lote e não modela fragmentação durante meses de uso real, sondas com TLS ou contenção de disco.

```bash
VPS_BENCH_IDLE_MS=5000 npm run bench
for services in 0 4 16; do
  VPS_BENCH_IDLE_MS=5000 VPS_BENCH_FIXTURE=1 VPS_BENCH_SERVICES=$services npm run bench
done
node scripts/storage-bench.ts
npm run build
```

Para reproduzir a V1, execute o primeiro comando com o código da revisão `1a99cad41d1fdd9152d7dda6340ecf13e332286f`. Resultados brutos em [benchmarks](benchmarks).
