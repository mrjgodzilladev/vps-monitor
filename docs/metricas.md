# Métricas e incidentes

| Métrica | Origem | Método |
| --- | --- | --- |
| CPU | `/proc/stat` | Diferença entre duas leituras do contador global. O percentual ativo exclui idle e iowait. Guest já está em user e nice. A primeira amostra, deltas negativos e amostras sem avanço ficam indisponíveis. |
| Carga | `/proc/loadavg` | Médias de 1, 5 e 15 minutos das tarefas em execução, prontas ou em espera ininterruptível. São valores absolutos do Linux. |
| RAM | `/proc/meminfo` | Total menos `MemAvailable`. Em kernels sem esse campo, estima disponibilidade com `MemFree + Buffers + Cached + SReclaimable − Shmem`. Campos em kB usam fator 1024. |
| Swap | `/proc/meminfo` | Total menos `SwapFree`. Capacidade zero indica swap desativada e percentual indisponível. |
| Armazenamento | `mountinfo` e `statfs` | Apenas sistemas de arquivos locais da lista autorizada. Livre usa `bfree`; disponível sem privilégios usa `bavail`. Uso divide os blocos ocupados pela capacidade. A deduplicação usa o dispositivo e, em Btrfs, a origem da montagem. |
| Rede | `/proc/net/dev` | Bytes por segundo calculados com o tempo monotônico entre leituras. Os contadores são inteiros de precisão arbitrária e saem da API como texto decimal. Interfaces são exibidas individualmente. Uma leitura ausente ou contador regressivo interrompe a taxa da interface. |
| Tempo ligado | `/proc/uptime` | Segundos de atividade do host. Uma regressão invalida os deltas de CPU e rede naquele ciclo. |

Montagens overlay, virtuais e remotas ficam fora da coleta. A ausência de um arquivo ou valores inválidos afetam a métrica correspondente. Se o ciclo inteiro atrasar mais de 15 s, a interface marca a última amostra como desatualizada. O modo nativo reporta as métricas visíveis no namespace Linux do serviço. O painel de cgroups tem fonte e estado próprios. O RSS e a CPU do processo aparecem apenas no benchmark local.

## Janelas

A coleta é iniciada a cada 5 s. Uma coleta em curso impede sobreposição. O frontend consulta o snapshot a cada 5 s, com backoff e cadência reduzida quando oculto. O histórico guarda mínimo, máximo, soma e contagem das medições válidas por janela de 1 e 5 min. O histórico retém 7 e 30 dias, respectivamente, com limpeza diária. A média combina somas e contagens para preservar o peso das amostras. As janelas de 7 e 30 dias retornam pontos de 10 e 30 minutos para limitar a resposta. O gráfico interrompe linhas quando uma janela inteira não tem medições. Horários são armazenados como epoch UTC em milissegundos e apresentados no fuso do navegador.

A disponibilidade HTTP usa a proporção de checks 2xx entre as verificações realizadas nas últimas 24 h. A tabela de detalhes exibe até 240 verificações do período. Os checks são retidos por 30 dias.

## Incidentes

CPU e RAM usam limites de 75% e 90%. Disco usa 80% e 90%. Swap usa 50% e 85%. A abertura, alteração de nível ou recuperação de uma métrica requer 15 s de observações consecutivas. Para reduzir oscilações, a saída de uma severidade exige ficar 5 pontos percentuais abaixo do respectivo limite. HTTP abre após 2 falhas consecutivas e escala após 3. A recuperação exige dois sucessos consecutivos. Dados ausentes interrompem a confirmação de uma transição.

Há um incidente aberto por origem por vez. O painel guarda início, última atualização, severidade, valor, limite e resolução, e calcula a duração. Incidentes resolvidos são retidos por 30 dias. Origens removidas da configuração deixam de produzir observações, e seus incidentes podem permanecer em aberto. Alertas são visíveis apenas no painel.
