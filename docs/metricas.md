# Métricas e incidentes

| Métrica | Origem | Método |
| --- | --- | --- |
| CPU | `/proc/stat` | Diferença entre duas leituras do contador global. O percentual ativo exclui idle e iowait. Guest já está em user e nice. A primeira amostra, deltas negativos e amostras sem avanço ficam indisponíveis. |
| CPU iowait e steal | `/proc/stat` | Cada delta é dividido pelo avanço total dos contadores. As séries são publicadas separadamente. |
| Carga | `/proc/loadavg` | Médias de 1, 5 e 15 minutos das tarefas em execução, prontas ou em espera ininterruptível. São valores absolutos do Linux. |
| RAM | `/proc/meminfo` | Total menos `MemAvailable`. Em kernels sem esse campo, estima disponibilidade com `MemFree + Buffers + Cached + SReclaimable − Shmem`. Campos em kB usam fator 1024. |
| Swap | `/proc/meminfo` | Total menos `SwapFree`. Capacidade zero indica swap desativada e percentual indisponível. |
| Armazenamento | `mountinfo` e `statfs` | Apenas sistemas de arquivos locais da lista autorizada. Livre usa `bfree`; disponível sem privilégios usa `bavail`. Uso divide os blocos ocupados pela capacidade. A deduplicação usa o dispositivo e, em Btrfs, a origem da montagem. |
| Rede | `/proc/net/dev` | Bytes por segundo calculados com o tempo monotônico entre leituras. Os contadores são inteiros de precisão arbitrária e saem da API como texto decimal. Interfaces são exibidas individualmente. Uma leitura ausente ou contador regressivo interrompe a taxa da interface. |
| I/O do dispositivo | `mountinfo` e `/proc/diskstats` | Leituras e escritas concluídas acumuladas. As taxas dividem o delta pelo intervalo monotônico em segundos. O primeiro delta, regressões e montagens sem associação direta, como Btrfs, ficam desconhecidos. |
| Tempo ligado | `/proc/uptime` | Segundos de atividade do host. Uma regressão invalida os deltas de CPU e rede naquele ciclo. |

Montagens overlay, virtuais e remotas ficam fora da coleta. A ausência de um arquivo ou valores inválidos afetam a métrica correspondente. Se o ciclo inteiro atrasar mais de 15 s, a interface marca a última amostra como desatualizada. O modo nativo reporta as métricas Linux visíveis ao processo. A capacidade e os contadores em `/proc` podem refletir um escopo mais amplo do que o limite de cgroup. O inventário mostra o limite do processo em campo separado quando observável. O cache representa o campo `Cached`. PSI de memória representa a fração de tempo com ao menos uma tarefa esperando memória, conforme a média de 10 s publicada pelo kernel. O painel de cgroups tem fonte e estado próprios. O RSS e a CPU do processo aparecem apenas no benchmark local.

## Janelas

A coleta é iniciada a cada 5 s. Uma coleta em curso impede sobreposição. O frontend consulta o snapshot a cada 5 s, com backoff e cadência reduzida quando oculto. O histórico guarda mínimo, máximo, soma e contagem das medições válidas por janela de 1 e 5 min. A retenção configurável varia de 1 a 30 dias, com limite de 7 dias para a resolução de 1 minuto. A limpeza roda na inicialização e diariamente, em transações limitadas com devolução do controle ao event loop. A média combina somas e contagens para preservar o peso das amostras. As janelas de 7 e 30 dias retornam pontos de 10 e 30 minutos para limitar a resposta. O gráfico interrompe linhas quando uma janela inteira não tem medições. A cobertura conta baldes com ao menos uma medição. Percentis de amostras brutas não são calculáveis com min, max, soma e contagem. Horários são armazenados como epoch UTC em milissegundos e apresentados no fuso do navegador.

A disponibilidade HTTP usa a proporção de checks 2xx entre as verificações realizadas nas últimas 24 h. Uma resposta HTTP agrega as 24 h em períodos de 15 min e pagina até 120 verificações por chamada. A ausência de verificações produz disponibilidade desconhecida. Consulte [VM-01](VM-01.md) para a metodologia de cobertura. Os checks seguem a retenção configurada.

## Incidentes

CPU e RAM usam limites de 75% e 90%. Disco usa 80% e 90%. Swap usa 50% e 85%. A abertura, alteração de nível ou recuperação de uma métrica requer 15 s de observações consecutivas. Para reduzir oscilações, a saída de uma severidade exige ficar 5 pontos percentuais abaixo do respectivo limite. HTTP abre após duas falhas consecutivas ou dois sucessos lentos (latência a partir de 1 s) e escala após três falhas. A recuperação exige dois sucessos consecutivos abaixo de 1 s. Falhas consecutivas e estado aberto sobrevivem ao reinício, enquanto candidatos em confirmação voltam a ser observados. Dados ausentes interrompem a confirmação de uma transição.

Há um incidente aberto por origem por vez. O painel guarda início, última atualização, severidade, valor, limite e resolução, e calcula a duração. Incidentes resolvidos seguem a retenção configurada. Reconhecimento, silêncio com expiração e notas persistem no SQLite. O incidente continua aberto durante o silêncio. O horário de início é o primeiro observado da condição confirmada. Origens removidas da configuração deixam de produzir observações, e seus incidentes podem permanecer em aberto. Alertas são visíveis apenas no painel.

## Planejamento

A folga de RAM e disco desconta do disponível a reserva sobre o total e o consumo adicional informado. Disco utiliza a primeira montagem configurada. A folga de CPU desconta do percentual disponível a reserva e a estimativa em pontos percentuais. Compare cenários como estimativas condicionais à amostra e ao seu escopo. Uma amostra com mais de 15 s produz projeções desconhecidas. O planejamento não extrapola crescimento de disco.

## Armazenamento

Com oito montagens, oito interfaces e 16 destinos, o limite nominal de 30 dias contém 599.040 agregados e 1.382.400 verificações em regime estacionário. O SQLite recebe um orçamento de 384 MiB em páginas do banco principal e o tamanho de WAL após truncamentos ou resets visa 16 MiB. O WAL pode crescer durante transações e sob leitores concorrentes. Bancos já maiores preservam suas páginas no ajuste de teto. A retenção libera páginas para reúso, sem compactação automática do arquivo.

Referências do kernel [I/O statistics](https://docs.kernel.org/admin-guide/iostats.html) e [PSI](https://docs.kernel.org/accounting/psi.html).
