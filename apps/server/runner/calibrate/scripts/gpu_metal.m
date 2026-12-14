// gpu_metal.m — medição da GPU pela API Metal, para a skill calibrar-mac.
//
// Compilar:
//   clang -O2 -fobjc-arc -framework Metal -framework Foundation -o gpu_metal gpu_metal.m
//
// Uso:
//   gpu_metal [--banda-mib N] [--passadas P] [--reps R] [--alvo-ms T]
//             [--sustentado S --janela J] [--so-info]
//
// O que mede (a saída é uma linha JSON em stdout):
//   info        nome da GPU, limite de memória que o macOS libera para a GPU
//               (recommendedMaxWorkingSetSize), estado térmico e modo de energia.
//   fluxo       leitura em fluxo de um buffer grande (produto matriz-vetor em
//               float32). É limitado pela banda de memória, como a geração de
//               texto de um modelo local. Resultado em GB/s.
//   calculo     cadeias de multiplicação e soma (FMA) sem tocar a memória, em
//               float32 e em float16. É limitado pelo poder de cálculo, como a
//               leitura do prompt e a difusão de imagem. Resultado em GFLOPS.
//   sustentado  o teste de cálculo repetido por S segundos, com a vazão de
//               cada janela, para ver a queda por aquecimento.
//
// Os shaders são compilados em tempo de execução pelo próprio macOS; não é
// preciso ter o Xcode completo, só as ferramentas de linha de comando.

#import <Foundation/Foundation.h>
#import <Metal/Metal.h>

static NSString *const kFonte =
    @"#include <metal_stdlib>\n"
     "using namespace metal;\n"
     "struct Par { uint colunas4; uint iters; };\n"
     "\n"
     "kernel void fluxo(const device packed_float4 *W [[buffer(0)]],\n"
     "                  const device packed_float4 *x [[buffer(1)]],\n"
     "                  device float *saida [[buffer(2)]],\n"
     "                  constant Par &p [[buffer(3)]],\n"
     "                  uint gid [[thread_position_in_grid]]) {\n"
     "    float4 a0 = float4(0.0), a1 = float4(0.0);\n"
     "    uint base = gid * p.colunas4;\n"
     "    for (uint j = 0; j < p.colunas4; j += 2) {\n"
     "        a0 += float4(W[base + j]) * float4(x[j]);\n"
     "        a1 += float4(W[base + j + 1]) * float4(x[j + 1]);\n"
     "    }\n"
     "    float4 a = a0 + a1;\n"
     "    saida[gid] = a.x + a.y + a.z + a.w;\n"
     "}\n"
     "\n"
     "kernel void calculo(device float *saida [[buffer(0)]],\n"
     "                    constant Par &p [[buffer(1)]],\n"
     "                    uint gid [[thread_position_in_grid]]) {\n"
     "    float f = float(gid & 1023u) * 1e-6;\n"
     "    float4 a = float4(1.0 + f), b = float4(1.5 + f);\n"
     "    float4 c = float4(2.0 + f), d = float4(2.5 + f);\n"
     "    const float4 m = float4(0.9999), k = float4(1e-4);\n"
     "    for (uint i = 0; i < p.iters; ++i) {\n"
     "        a = fma(a, m, k); b = fma(b, m, k);\n"
     "        c = fma(c, m, k); d = fma(d, m, k);\n"
     "    }\n"
     "    float4 r = a + b + c + d;\n"
     "    saida[gid] = r.x + r.y + r.z + r.w;\n"
     "}\n"
     "\n"
     "kernel void calculo16(device float *saida [[buffer(0)]],\n"
     "                      constant Par &p [[buffer(1)]],\n"
     "                      uint gid [[thread_position_in_grid]]) {\n"
     "    half f = half(gid & 255u) * 1e-4h;\n"
     "    half4 a = half4(1.0h + f), b = half4(1.5h + f);\n"
     "    half4 c = half4(2.0h + f), d = half4(2.5h + f);\n"
     "    const half4 m = half4(0.999h), k = half4(1e-3h);\n"
     "    for (uint i = 0; i < p.iters; ++i) {\n"
     "        a = fma(a, m, k); b = fma(b, m, k);\n"
     "        c = fma(c, m, k); d = fma(d, m, k);\n"
     "    }\n"
     "    half4 r = a + b + c + d;\n"
     "    saida[gid] = float(r.x + r.y + r.z + r.w);\n"
     "}\n";

typedef struct {
    uint32_t colunas4;
    uint32_t iters;
} Par;

static const double kFlopsPorIter = 32.0;  // 4 cadeias x 4 pistas x (1 mult + 1 soma)

static double relogio(void) {
    return [NSProcessInfo processInfo].systemUptime;
}

static NSString *lista(NSArray<NSNumber *> *v, NSString *formato) {
    NSMutableArray *p = [NSMutableArray array];
    for (NSNumber *n in v) [p addObject:[NSString stringWithFormat:formato, n.doubleValue]];
    return [NSString stringWithFormat:@"[%@]", [p componentsJoinedByString:@","]];
}

static void falha(NSString *codigo, NSString *detalhe) {
    NSString *d = [[detalhe ?: @"" stringByReplacingOccurrencesOfString:@"\\" withString:@"/"]
        stringByReplacingOccurrencesOfString:@"\"" withString:@"'"];
    d = [d stringByReplacingOccurrencesOfString:@"\n" withString:@" "];
    printf("{\"erro\":\"%s\",\"detalhe\":\"%s\"}\n", codigo.UTF8String, d.UTF8String);
}

// Roda um pipeline de cálculo e devolve o tempo de GPU em segundos (ou < 0).
static double rodar_calculo(id<MTLCommandQueue> fila, id<MTLComputePipelineState> pipe,
                            id<MTLBuffer> saida, uint32_t threads, uint32_t iters) {
    Par par = {0, iters};
    id<MTLCommandBuffer> cb = [fila commandBuffer];
    id<MTLComputeCommandEncoder> enc = [cb computeCommandEncoder];
    [enc setComputePipelineState:pipe];
    [enc setBuffer:saida offset:0 atIndex:0];
    [enc setBytes:&par length:sizeof(par) atIndex:1];
    NSUInteger w = MIN(pipe.maxTotalThreadsPerThreadgroup, (NSUInteger)256);
    [enc dispatchThreads:MTLSizeMake(threads, 1, 1) threadsPerThreadgroup:MTLSizeMake(w, 1, 1)];
    [enc endEncoding];
    double t0 = relogio();
    [cb commit];
    [cb waitUntilCompleted];
    double parede = relogio() - t0;
    if (cb.error) return -1.0;
    double gpu = cb.GPUEndTime - cb.GPUStartTime;
    return gpu > 0 ? gpu : parede;
}

int main(int argc, char **argv) {
    @autoreleasepool {
        long bandaMib = 1024;
        int passadas = 16, reps = 5;
        double alvoMs = 250.0, sustentado = 0.0, janela = 5.0;
        BOOL soInfo = NO;
        for (int i = 1; i < argc; i++) {
            NSString *a = @(argv[i]);
            NSString *v = (i + 1 < argc) ? @(argv[i + 1]) : nil;
            if ([a isEqualToString:@"--so-info"]) { soInfo = YES; continue; }
            if (!v) continue;
            if ([a isEqualToString:@"--banda-mib"]) { bandaMib = v.integerValue; i++; }
            else if ([a isEqualToString:@"--passadas"]) { passadas = v.intValue; i++; }
            else if ([a isEqualToString:@"--reps"]) { reps = v.intValue; i++; }
            else if ([a isEqualToString:@"--alvo-ms"]) { alvoMs = v.doubleValue; i++; }
            else if ([a isEqualToString:@"--sustentado"]) { sustentado = v.doubleValue; i++; }
            else if ([a isEqualToString:@"--janela"]) { janela = v.doubleValue; i++; }
        }
        if (passadas < 1) passadas = 1;
        if (reps < 1) reps = 1;

        id<MTLDevice> dev = MTLCreateSystemDefaultDevice();
        if (!dev) { falha(@"sem_metal", @"nenhuma GPU com Metal foi encontrada"); return 2; }

        NSProcessInfo *pi = [NSProcessInfo processInfo];
        NSMutableString *json = [NSMutableString string];
        [json appendFormat:@"{\"gpu\":\"%@\",\"memoria_unificada\":%s,"
                            "\"limite_gpu_bytes\":%llu,\"maior_buffer_bytes\":%llu,"
                            "\"memoria_fisica_bytes\":%llu,\"estado_termico\":%ld,"
                            "\"pouca_energia\":%s",
                           dev.name, dev.hasUnifiedMemory ? "true" : "false",
                           (unsigned long long)dev.recommendedMaxWorkingSetSize,
                           (unsigned long long)dev.maxBufferLength,
                           (unsigned long long)pi.physicalMemory, (long)pi.thermalState,
                           pi.lowPowerModeEnabled ? "true" : "false"];
        if (soInfo) {
            [json appendString:@"}"];
            printf("%s\n", json.UTF8String);
            return 0;
        }

        NSError *erro = nil;
        id<MTLLibrary> lib = [dev newLibraryWithSource:kFonte options:nil error:&erro];
        if (!lib) { falha(@"shader", erro.localizedDescription); return 3; }
        id<MTLComputePipelineState> pFluxo =
            [dev newComputePipelineStateWithFunction:[lib newFunctionWithName:@"fluxo"] error:&erro];
        id<MTLComputePipelineState> pCalc =
            [dev newComputePipelineStateWithFunction:[lib newFunctionWithName:@"calculo"] error:&erro];
        id<MTLComputePipelineState> pCalc16 =
            [dev newComputePipelineStateWithFunction:[lib newFunctionWithName:@"calculo16"] error:&erro];
        if (!pFluxo || !pCalc || !pCalc16) { falha(@"pipeline", erro.localizedDescription); return 3; }
        id<MTLCommandQueue> fila = [dev newCommandQueue];

        // ------------------------------------------------------------------
        // Cálculo puro (float32 e float16)
        // ------------------------------------------------------------------
        const uint32_t threads = 1u << 18;
        id<MTLBuffer> saidaCalc = [dev newBufferWithLength:threads * sizeof(float)
                                                   options:MTLResourceStorageModeShared];
        NSArray *pipes = @[pCalc, pCalc16];
        NSArray *nomes = @[@"calculo_f32", @"calculo_f16"];
        uint32_t itersFinais[2] = {0, 0};
        for (NSUInteger k = 0; k < pipes.count; k++) {
            id<MTLComputePipelineState> pipe = pipes[k];
            uint32_t iters = 256;
            rodar_calculo(fila, pipe, saidaCalc, threads, iters);  // aquecimento
            // Calibra o número de iterações para o teste durar perto do alvo.
            for (int passo = 0; passo < 4; passo++) {
                double t = rodar_calculo(fila, pipe, saidaCalc, threads, iters);
                if (t <= 0) { falha(@"gpu_calculo", @"o comando falhou na GPU"); return 4; }
                if (t * 1000.0 >= alvoMs * 0.5) break;
                double fator = (alvoMs / 1000.0) / t;
                if (fator > 16.0) fator = 16.0;
                double novo = (double)iters * fator;
                if (novo > 4.0e6) novo = 4.0e6;
                iters = (uint32_t)novo;
            }
            itersFinais[k] = iters;
            NSMutableArray<NSNumber *> *amostras = [NSMutableArray array];
            for (int r = 0; r < reps; r++) {
                double t = rodar_calculo(fila, pipe, saidaCalc, threads, iters);
                if (t <= 0) { falha(@"gpu_calculo", @"o comando falhou na GPU"); return 4; }
                [amostras addObject:@((double)threads * (double)iters * kFlopsPorIter / t / 1e9)];
            }
            [json appendFormat:@",\"%@_gflops\":%@,\"%@_iters\":%u", nomes[k],
                               lista(amostras, @"%.2f"), nomes[k], iters];
        }
        float conferencia = ((float *)saidaCalc.contents)[1];
        [json appendFormat:@",\"calculo_conferencia\":%.4f", conferencia];

        // ------------------------------------------------------------------
        // Leitura em fluxo (banda de memória vista pela GPU)
        // ------------------------------------------------------------------
        if (sustentado <= 0.0 && bandaMib >= 64) {
            // 1 KiB por linha. Linhas curtas põem mais threads lendo regiões
            // diferentes ao mesmo tempo; nos testes deste projeto, linhas de
            // 16 KiB ou mais derrubaram a vazão medida em até 60%.
            const uint32_t colunas4 = 64;
            const uint64_t bytesLinha = (uint64_t)colunas4 * 16;
            uint64_t bytes = (uint64_t)bandaMib * 1024 * 1024;
            uint64_t teto = dev.maxBufferLength;
            if (bytes > teto) bytes = teto;
            uint32_t linhas = (uint32_t)(bytes / bytesLinha);
            bytes = (uint64_t)linhas * bytesLinha;
            id<MTLBuffer> W = [dev newBufferWithLength:bytes options:MTLResourceStorageModeShared];
            id<MTLBuffer> x = [dev newBufferWithLength:bytesLinha options:MTLResourceStorageModeShared];
            id<MTLBuffer> saida = [dev newBufferWithLength:(NSUInteger)linhas * sizeof(float)
                                                   options:MTLResourceStorageModeShared];
            if (!W || !x || !saida) { falha(@"sem_memoria", @"buffer da GPU não foi criado"); return 5; }
            float um = 1.0f;
            memset_pattern4(W.contents, &um, bytes);
            memset_pattern4(x.contents, &um, bytesLinha);
            Par par = {colunas4, 0};
            NSMutableArray<NSNumber *> *amostras = [NSMutableArray array];
            for (int r = -1; r < reps; r++) {  // r = -1 é o aquecimento
                id<MTLCommandBuffer> cb = [fila commandBuffer];
                id<MTLComputeCommandEncoder> enc = [cb computeCommandEncoder];
                [enc setComputePipelineState:pFluxo];
                [enc setBuffer:W offset:0 atIndex:0];
                [enc setBuffer:x offset:0 atIndex:1];
                [enc setBuffer:saida offset:0 atIndex:2];
                [enc setBytes:&par length:sizeof(par) atIndex:3];
                NSUInteger w = MIN(pFluxo.maxTotalThreadsPerThreadgroup, (NSUInteger)256);
                int n = (r < 0) ? 1 : passadas;
                for (int p = 0; p < n; p++) {
                    [enc dispatchThreads:MTLSizeMake(linhas, 1, 1)
                        threadsPerThreadgroup:MTLSizeMake(w, 1, 1)];
                }
                [enc endEncoding];
                double t0 = relogio();
                [cb commit];
                [cb waitUntilCompleted];
                double parede = relogio() - t0;
                if (cb.error) { falha(@"gpu_fluxo", cb.error.localizedDescription); return 4; }
                double t = cb.GPUEndTime - cb.GPUStartTime;
                if (t <= 0) t = parede;
                if (r >= 0) [amostras addObject:@((double)bytes * n / 1e9 / t)];
            }
            float esperado = (float)colunas4 * 4.0f;
            float visto = ((float *)saida.contents)[linhas / 2];
            [json appendFormat:@",\"fluxo_gbs\":%@,\"fluxo_mib\":%llu,\"fluxo_passadas\":%d,"
                                "\"fluxo_confere\":%s",
                               lista(amostras, @"%.2f"), bytes / (1024 * 1024), passadas,
                               (visto == esperado) ? "true" : "false"];
        }

        // ------------------------------------------------------------------
        // Carga sustentada (queda por aquecimento)
        // ------------------------------------------------------------------
        if (sustentado > 0.0) {
            NSMutableArray<NSNumber *> *janelas = [NSMutableArray array];
            uint32_t iters = itersFinais[0];
            double fim = relogio() + sustentado;
            while (relogio() < fim) {
                double fimJanela = relogio() + janela;
                double flops = 0.0, tempo = 0.0;
                while (relogio() < fimJanela) {
                    double t = rodar_calculo(fila, pCalc, saidaCalc, threads, iters);
                    if (t <= 0) break;
                    flops += (double)threads * (double)iters * kFlopsPorIter;
                    tempo += t;
                }
                if (tempo > 0) [janelas addObject:@(flops / tempo / 1e9)];
            }
            [json appendFormat:@",\"sustentado_gflops\":%@,\"sustentado_janela_s\":%.1f,"
                                "\"estado_termico_final\":%ld",
                               lista(janelas, @"%.2f"), janela, (long)pi.thermalState];
        }

        [json appendString:@"}"];
        printf("%s\n", json.UTF8String);
    }
    return 0;
}
