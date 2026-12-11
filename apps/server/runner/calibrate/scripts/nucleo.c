// nucleo.c — núcleo de medição de CPU e de memória da skill calibrar-mac.
//
// Compilar:  clang -O3 -o nucleo nucleo.c
//
// Modos (a saída é sempre uma linha JSON em stdout):
//   nucleo escala <segundos> <k1,k2,...>
//       Para cada número de threads k, roda dois trabalhos por <segundos>:
//       "fp" (multiplicação de matrizes pequenas, em ponto flutuante) e
//       "int" (cadeia de multiplicação, tabela e desvio imprevisível).
//       Devolve a vazão total de cada um.
//   nucleo banda <threads> <MiB por vetor> <passadas> <repeticoes>
//       Mede a vazão de memória com vetores maiores que o cache:
//       leitura pura (soma), cópia e tríade (a = b + s*c).
//   nucleo sustentado <threads> <segundos> <janela>
//       Roda o trabalho "fp" em todos os threads e devolve a vazão por
//       janela, para ver a queda por aquecimento.
//
// Os trabalhos não usam nenhum dado da máquina além do relógio.

#include <pthread.h>
#include <pthread/qos.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

static double agora(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC_RAW, &ts);
    return (double)ts.tv_sec + (double)ts.tv_nsec * 1e-9;
}

static void dormir(double segundos) {
    struct timespec ts;
    ts.tv_sec = (time_t)segundos;
    ts.tv_nsec = (long)((segundos - (double)ts.tv_sec) * 1e9);
    nanosleep(&ts, NULL);
}

// ---------------------------------------------------------------------------
// Trabalho "fp": C = A x B com matrizes N x N de double, na ordem i-k-j, que o
// compilador vetoriza sem precisar de -ffast-math. Cabe no cache L1/L2.
// ---------------------------------------------------------------------------
#define FP_N 48
#define FP_REPETE 16
#define FP_FLOPS_POR_BLOCO (2.0 * FP_N * FP_N * FP_N * FP_REPETE)

static double bloco_fp(double *restrict a, double *restrict b, double *restrict c) {
    for (int r = 0; r < FP_REPETE; r++) {
        memset(c, 0, sizeof(double) * FP_N * FP_N);
        for (int i = 0; i < FP_N; i++) {
            for (int k = 0; k < FP_N; k++) {
                double aik = a[i * FP_N + k];
                for (int j = 0; j < FP_N; j++) {
                    c[i * FP_N + j] += aik * b[k * FP_N + j];
                }
            }
        }
        // Realimenta um pouco do resultado para o compilador não descartar nada.
        a[(r * 7) % (FP_N * FP_N)] = c[(r * 13) % (FP_N * FP_N)] * 1e-6 + 0.5;
    }
    return c[FP_N + 1];
}

// ---------------------------------------------------------------------------
// Trabalho "int": cadeia dependente de multiplicação de 64 bits, consulta a
// uma tabela pequena e um desvio que o processador não consegue prever.
// ---------------------------------------------------------------------------
#define INT_ITERS 200000
#define INT_TABELA 512

static uint64_t bloco_int(uint64_t h, const uint64_t *tab) {
    for (uint32_t i = 0; i < INT_ITERS; i++) {
        h ^= tab[h & (INT_TABELA - 1)];
        h *= 0x9E3779B97F4A7C15ull;
        h ^= h >> 29;
        if (h & 1) {
            h += i;
        } else {
            h ^= (uint64_t)i << 7;
        }
    }
    return h;
}

typedef struct {
    int tipo;                 // 0 = fp, 1 = int
    atomic_int *partida;
    atomic_int *parar;
    uint64_t blocos;
    double descarte;
} ArgTrabalho;

static void *fio_trabalho(void *p) {
    ArgTrabalho *arg = (ArgTrabalho *)p;
    pthread_set_qos_class_self_np(QOS_CLASS_USER_INTERACTIVE, 0);

    double *a = NULL, *b = NULL, *c = NULL;
    uint64_t tab[INT_TABELA];
    if (arg->tipo == 0) {
        a = (double *)malloc(sizeof(double) * FP_N * FP_N);
        b = (double *)malloc(sizeof(double) * FP_N * FP_N);
        c = (double *)malloc(sizeof(double) * FP_N * FP_N);
        for (int i = 0; i < FP_N * FP_N; i++) {
            a[i] = 0.5 + (double)(i % 17) * 1e-3;
            b[i] = 0.25 + (double)(i % 13) * 1e-3;
        }
    } else {
        uint64_t s = 0x243F6A8885A308D3ull;
        for (int i = 0; i < INT_TABELA; i++) {
            s ^= s << 13; s ^= s >> 7; s ^= s << 17;
            tab[i] = s;
        }
    }

    while (!atomic_load_explicit(arg->partida, memory_order_acquire)) {
        // espera ativa curta: todos os threads largam juntos
    }

    uint64_t blocos = 0;
    double descarte = 0.0;
    uint64_t h = 0x1234567ull + (uint64_t)(uintptr_t)arg;
    while (!atomic_load_explicit(arg->parar, memory_order_relaxed)) {
        if (arg->tipo == 0) {
            descarte += bloco_fp(a, b, c);
        } else {
            h = bloco_int(h, tab);
        }
        blocos++;
    }
    arg->blocos = blocos;
    arg->descarte = descarte + (double)(h & 0xFF);
    free(a); free(b); free(c);
    return NULL;
}

// Roda k threads de um tipo por "segundos" e devolve blocos por segundo.
static double rodar(int tipo, int k, double segundos) {
    pthread_t *fios = (pthread_t *)calloc((size_t)k, sizeof(pthread_t));
    ArgTrabalho *args = (ArgTrabalho *)calloc((size_t)k, sizeof(ArgTrabalho));
    atomic_int partida = 0, parar = 0;
    for (int i = 0; i < k; i++) {
        args[i].tipo = tipo;
        args[i].partida = &partida;
        args[i].parar = &parar;
        pthread_create(&fios[i], NULL, fio_trabalho, &args[i]);
    }
    dormir(0.02);  // dá tempo de todos os threads chegarem à largada
    double t0 = agora();
    atomic_store_explicit(&partida, 1, memory_order_release);
    dormir(segundos);
    atomic_store_explicit(&parar, 1, memory_order_relaxed);
    uint64_t total = 0;
    for (int i = 0; i < k; i++) {
        pthread_join(fios[i], NULL);
        total += args[i].blocos;
    }
    double t1 = agora();
    free(fios); free(args);
    return (double)total / (t1 - t0);
}

static int modo_escala(int argc, char **argv) {
    if (argc < 4) return 2;
    double segundos = atof(argv[2]);
    char *lista = strdup(argv[3]);
    printf("{\"modo\":\"escala\",\"segundos\":%.3f,\"fp_flops_por_bloco\":%.0f,"
           "\"int_iters_por_bloco\":%d,\"pontos\":[", segundos, FP_FLOPS_POR_BLOCO, INT_ITERS);
    int primeiro = 1;
    for (char *tok = strtok(lista, ","); tok; tok = strtok(NULL, ",")) {
        int k = atoi(tok);
        if (k < 1) continue;
        double fp = rodar(0, k, segundos);
        double in = rodar(1, k, segundos);
        printf("%s{\"threads\":%d,\"fp_blocos_s\":%.3f,\"fp_gflops\":%.4f,"
               "\"int_blocos_s\":%.3f,\"int_miters_s\":%.3f}",
               primeiro ? "" : ",", k, fp, fp * FP_FLOPS_POR_BLOCO / 1e9,
               in, in * INT_ITERS / 1e6);
        primeiro = 0;
    }
    printf("]}\n");
    free(lista);
    return 0;
}

static int modo_sustentado(int argc, char **argv) {
    if (argc < 5) return 2;
    int k = atoi(argv[2]);
    double segundos = atof(argv[3]);
    double janela = atof(argv[4]);
    if (k < 1 || janela <= 0.0) return 2;
    int n = (int)(segundos / janela);
    printf("{\"modo\":\"sustentado\",\"threads\":%d,\"janela_s\":%.2f,\"gflops\":[", k, janela);
    for (int i = 0; i < n; i++) {
        double fp = rodar(0, k, janela);
        printf("%s%.3f", i ? "," : "", fp * FP_FLOPS_POR_BLOCO / 1e9);
        fflush(stdout);
    }
    printf("]}\n");
    return 0;
}

// ---------------------------------------------------------------------------
// Banda de memória
// ---------------------------------------------------------------------------
typedef struct {
    int teste;       // 0 = leitura, 1 = cópia, 2 = tríade
    double *a, *b, *c;
    size_t ini, fim;
    int passadas;
    atomic_int *partida;
    double soma;
} ArgBanda;

static void *fio_banda(void *p) {
    ArgBanda *g = (ArgBanda *)p;
    pthread_set_qos_class_self_np(QOS_CLASS_USER_INTERACTIVE, 0);
    while (!atomic_load_explicit(g->partida, memory_order_acquire)) { }
    double soma = 0.0;
    for (int r = 0; r < g->passadas; r++) {
        if (g->teste == 0) {
            // Soma inteira sobre os mesmos bytes: é associativa, então o
            // compilador vetoriza e o laço fica limitado pela memória, não
            // pela latência da soma em ponto flutuante.
            const uint64_t *restrict u = (const uint64_t *)(const void *)g->a;
            uint64_t s = 0;
#pragma clang loop vectorize(enable) interleave_count(8)
            for (size_t i = g->ini; i < g->fim; i++) s += u[i];
            soma += (double)(s & 0xFFFFF);
        } else if (g->teste == 1) {
            memcpy(g->c + g->ini, g->a + g->ini, (g->fim - g->ini) * sizeof(double));
            soma += g->c[g->ini];
        } else {
            const double s = 3.0;
            double *restrict a = g->a, *restrict b = g->b, *restrict c = g->c;
            for (size_t i = g->ini; i < g->fim; i++) a[i] = b[i] + s * c[i];
            soma += a[g->ini];
        }
    }
    g->soma = soma;
    return NULL;
}

static double rodar_banda(int teste, int k, double *a, double *b, double *c,
                          size_t n, int passadas) {
    pthread_t *fios = (pthread_t *)calloc((size_t)k, sizeof(pthread_t));
    ArgBanda *args = (ArgBanda *)calloc((size_t)k, sizeof(ArgBanda));
    atomic_int partida = 0;
    for (int i = 0; i < k; i++) {
        args[i].teste = teste;
        args[i].a = a; args[i].b = b; args[i].c = c;
        args[i].ini = n * (size_t)i / (size_t)k;
        args[i].fim = n * (size_t)(i + 1) / (size_t)k;
        args[i].passadas = passadas;
        args[i].partida = &partida;
        pthread_create(&fios[i], NULL, fio_banda, &args[i]);
    }
    dormir(0.02);
    double t0 = agora();
    atomic_store_explicit(&partida, 1, memory_order_release);
    double soma = 0.0;
    for (int i = 0; i < k; i++) {
        pthread_join(fios[i], NULL);
        soma += args[i].soma;
    }
    double t1 = agora();
    free(fios); free(args);
    // bytes movidos por elemento, na convenção do STREAM
    double bytes_por_elem = (teste == 0) ? 8.0 : (teste == 1 ? 16.0 : 24.0);
    double gb = bytes_por_elem * (double)n * (double)passadas / 1e9;
    if (soma == 12345.678) fprintf(stderr, "%f\n", soma);  // usa o resultado
    return gb / (t1 - t0);
}

static int modo_banda(int argc, char **argv) {
    if (argc < 6) return 2;
    int k = atoi(argv[2]);
    size_t mib = (size_t)atol(argv[3]);
    int passadas = atoi(argv[4]);
    int reps = atoi(argv[5]);
    if (k < 1 || mib < 8 || passadas < 1 || reps < 1) return 2;
    size_t n = mib * 1024 * 1024 / sizeof(double);
    double *a = NULL, *b = NULL, *c = NULL;
    if (posix_memalign((void **)&a, 16384, n * sizeof(double)) ||
        posix_memalign((void **)&b, 16384, n * sizeof(double)) ||
        posix_memalign((void **)&c, 16384, n * sizeof(double))) {
        printf("{\"modo\":\"banda\",\"erro\":\"sem_memoria\"}\n");
        return 1;
    }
    for (size_t i = 0; i < n; i++) { a[i] = 1.0; b[i] = 2.0; c[i] = 0.5; }

    printf("{\"modo\":\"banda\",\"threads\":%d,\"mib_por_vetor\":%zu,\"passadas\":%d,",
           k, mib, passadas);
    const char *nomes[3] = {"leitura_gbs", "copia_gbs", "triade_gbs"};
    for (int t = 0; t < 3; t++) {
        printf("\"%s\":[", nomes[t]);
        rodar_banda(t, k, a, b, c, n, 1);  // aquecimento, descartado
        for (int r = 0; r < reps; r++) {
            double v = rodar_banda(t, k, a, b, c, n, passadas);
            printf("%s%.3f", r ? "," : "", v);
        }
        printf("]%s", t < 2 ? "," : "");
    }
    printf("}\n");
    free(a); free(b); free(c);
    return 0;
}

int main(int argc, char **argv) {
    if (argc < 2) {
        fprintf(stderr, "uso: nucleo escala|banda|sustentado ...\n");
        return 2;
    }
    if (!strcmp(argv[1], "escala")) return modo_escala(argc, argv);
    if (!strcmp(argv[1], "banda")) return modo_banda(argc, argv);
    if (!strcmp(argv[1], "sustentado")) return modo_sustentado(argc, argv);
    fprintf(stderr, "modo desconhecido: %s\n", argv[1]);
    return 2;
}
