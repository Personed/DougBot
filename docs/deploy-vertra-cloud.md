# Deploy enxuto do TALOS: SQLite + gateway whatsmeow

Este guia cobre o compose de produção validado localmente e o deploy nativo na Vertra Cloud.

A stack tem apenas dois serviços:

- `talos`: app TALOS em Bun, com SQLite em `/app/data/talos.db` e arquivos em `/app/data/files`.
- `whatsmeow`: gateway WhatsApp em Go, com sessão em `/app/data/whatsapp.db`.

Não há PostgreSQL, Redis, Evolution API, worker Python de áudio, sidecar de backup, updater, serviço de embeddings, meeting bot nem proxy obrigatório.

## Validação local executada

Comando executado em uma cópia limpa desta branch:

```sh
docker compose -f docker-compose.prod.yml --env-file .env up -d --build
```

Resultado em 2026-12-11, após boot completo em volume novo e uma recriação sem apagar o volume:

| Verificação | Resultado |
| --- | --- |
| `GET http://127.0.0.1:3000/api/health` | HTTP 200, `database: ok` |
| `GET http://127.0.0.1:18080/health` | HTTP 200 |
| `GET http://127.0.0.1:18080/status` com `apikey` | HTTP 200, `state: disconnected` |
| `GET http://127.0.0.1:18080/qr` com `apikey` | HTTP 200, `state: disconnected` |
| Log do app | `applying database migrations`, depois `listening`, sem erro de migração |
| Banco SQLite | `/app/data/talos.db` criado; 290 tabelas |
| Banco do WhatsApp | `/app/data/whatsapp.db` criado |
| Persistência | após `down` + `up` sem `-v`, `talos.db` e `whatsapp.db` continuaram presentes; `/api/health` e `/status` responderam 200 |
| Memória total (`VmRSS` dos processos app+gateway) | 202.739.712 bytes (188,8 MiB; 138.059.776 bytes/131,7 MiB anônimos) após recriação |
| Memória exibida por `docker stats` após recriação | 128,6 MiB app + 6,3 MiB gateway = 134,9 MiB |

A medida de RSS total e a leitura de `docker stats` ficaram abaixo da meta de 200 MiB. O boot foi testado com os dois containers rodando como UID/GID `1000:1000`, root filesystem read-only, `no-new-privileges` e capabilities removidas.

## Boot local ou em um host Docker

Em uma checkout limpo:

```sh
cp .env.example .env
{
  echo "TALOS_SECRET=$(openssl rand -base64 48)"
  echo "WHATSAPP_GATEWAY_KEY=$(openssl rand -hex 32)"
  echo "PUBLIC_URL=http://localhost:3000"
} >> .env
chmod 600 .env

docker compose -f docker-compose.prod.yml --env-file .env up -d --build
```

Para uma instalação pública, ajuste antes do boot:

```sh
sed -i 's|^PUBLIC_URL=.*|PUBLIC_URL=https://talos.seudominio.com|' .env
```

O compose publica o app em `127.0.0.1:3000` e o gateway em `127.0.0.1:18080` por padrão. Em um host com proxy/TLS próprio, mantenha esses bindings em loopback. Para exposição direta do app (sem proxy; não recomendado para produção), use `BIND_ADDRESS=0.0.0.0` no ambiente do Compose.

Validação manual depois do boot:

```sh
KEY=$(sed -n 's/^WHATSAPP_GATEWAY_KEY=//p' .env)
curl -i http://127.0.0.1:3000/api/health
curl -i -H "apikey: $KEY" http://127.0.0.1:18080/status
curl -i -H "apikey: $KEY" http://127.0.0.1:18080/qr
docker compose -f docker-compose.prod.yml --env-file .env logs talos | grep -E 'applying database migrations|listening'
docker stats --no-stream $(docker compose -f docker-compose.prod.yml --env-file .env ps -q)
```

Os dados sobrevivem a recriações no volume nomeado do projeto Compose. Como o projeto não fixa `name` nem um nome externo de volume, duas instalações em diretórios diferentes não compartilham bancos nem sessões por acidente. Para apagar intencionalmente sessão, histórico e arquivos:

```sh
docker compose -f docker-compose.prod.yml --env-file .env down -v
```

## Deploy nativo na Vertra Cloud

A Vertra Cloud não executa `docker-compose.yml` como um stack. O arquivo `vertracloud.template.yaml` desta branch é o manifesto nativo (decisão em `docs/adr/9008-vertra-cloud-template.md`): ele cria os dois serviços como apps Vertra, cada um rodando como UID 1000, sem root, com `/app` como único disco persistente e os bancos em `/app/data`.

Decisões do manifesto:

- O app é um serviço Bun compilado para `talos-server` no build, não uma imagem Docker customizada. Isso evita a regra da Vertra que recusa `VOLUME` em `/app` em Dockerfiles e mantém o runtime próximo ao medido no compose.
- O gateway é um serviço Go compilado de `gateway/whatsmeow`.
- Os dois serviços escutam na porta 80 porque a Vertra exige essa porta para apps web; `PORT`, `HOST` e `NODE_ENV` não são declarados em `env` porque a plataforma reserva esses nomes.
- `TALOS_SECRET` e `WHATSAPP_GATEWAY_KEY` são gerados uma vez pela plataforma e compartilhados apenas entre os dois serviços.
- O gateway fica publicado na web porque a comunicação app-para-app da Vertra usa URL pública. As rotas de sessão/envio exigem `apikey`; `/health` é o único endpoint público sem segredo. Tokens de instância e segredos de webhook não aparecem em paths porque o Analytics da Vertra mostra rotas: as rotas de instância usam o hash SHA-256 do token e o webhook usa path fixo com credencial derivada da chave em header.
- Cada serviço publicado precisa de no mínimo 512 MB reservados na Vertra. O valor recomendado do app no template é 3584 MB para que até um deploy aceito com os padrões do painel termine a primeira compilação; depois do boot ele é reduzido para 512 MB, e a stack reserva 1024 MB no total embora o consumo real medido seja ~142 MiB.
- A primeira compilação do front-end é mais alta que o runtime: `vite build --mode vertra` teve pico de 3.150.088 KiB e passou em um cgroup de 3584 MB com 3 vCPUs. Por isso o deploy inicial abaixo usa 3584 MB para `talos` e 512 MB para `whatsmeow`; depois do boot o app é reduzido para 512 MB. O build também gera o runner e o instalador de computadores servidos pelo app.
- O app e o gateway têm discos `/app` separados. Isso é suficiente: mídia enviada ao WhatsApp trafega por multipart HTTP; o compartilhamento de filesystem do compose é apenas uma otimização local.

### Primeira criação do template

Instale a CLI e autentique-se com uma API key da Vertra com escopos `templates:read`, `templates:write`, `templates:deploy` e `apps:write` (este último para reduzir a RAM depois do build). A conta precisa de um plano que permita criar templates privados (Pro ou superior, segundo a regra atual da Vertra); usar um template já criado não exige recriá-lo:

```sh
curl -fsSL https://cli.vertracloud.app/install | sh
export VERTRA_API_KEY='cole-sua-api-key-aqui'
```

Na raiz desta branch/repositório:

```sh
vertra template validate .
vertra template create . --changelog "TALOS SQLite + whatsmeow"
```

Depois, para atualizações do mesmo template:

```sh
vertra template create . --template talos-talos --changelog "Atualização do TALOS"
```

### Comando exato de deploy

Depois que o template existir na conta:

```sh
curl -X POST "https://api.vertracloud.app/v1/templates/talos-talos/deploy" \
  -H "Authorization: Bearer $VERTRA_API_KEY" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: $(cat /proc/sys/kernel/random/uuid)" \
  -d '{
    "name": "talos",
    "services": {
      "talos": { "ram": 3584 },
      "whatsmeow": { "ram": 512 }
    }
  }'
```

A resposta `202` contém o `id` do job. Para acompanhar em tempo real:

```sh
curl -N "https://api.vertracloud.app/v1/template-deploys/<job-id>/events" \
  -H "Authorization: Bearer $VERTRA_API_KEY" \
  -H "Accept: text/event-stream"
```

Quando o job terminar com `succeeded`, reduza o app de volta ao envelope de runtime. O build já foi concluído; 512 MB é o mínimo da Vertra para um app publicado na web:

```sh
curl -fsSL "https://api.vertracloud.app/v1/template-deploys/<job-id>" \
  -H "Authorization: Bearer $VERTRA_API_KEY" -o /tmp/talos-deploy.json
APP_ID=$(jq -r '.response.resources[] | select(.resource_type == "application" and .service_id == "talos") | .resource_id' /tmp/talos-deploy.json)
curl -X PATCH "https://api.vertracloud.app/v1/apps/$APP_ID/config" \
  -H "Authorization: Bearer $VERTRA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"ram":512}'
```

Sem `jq`, copie o `resource_id` do recurso `service_id=talos` no painel ou na resposta do job. O deploy inicial com 3584+512 MB precisa de 4096 MB livres no momento do build; depois dessa redução a stack reserva 1024 MB. Em uma atualização futura que troque o código, aumente `talos` novamente para 3584 MB antes do deploy e reduza para 512 MB depois.

Abra a URL de `talos` mostrada nos outputs/painel, crie a primeira conta e conecte o WhatsApp em **Canais → WhatsApp**. O QR Code e o status aparecem na própria interface; o botão **Desconectar WhatsApp** usa a rota de logout do gateway.

## Limites conhecidos desta validação

- O boot compose foi validado de ponta a ponta nesta branch.
- O manifesto Vertra foi validado contra o JSON Schema oficial (`/templates/schema/v1.json`), e o build web passou em cgroup local de 3584 MB/3 vCPUs, mas o template não foi deployado em uma conta Vertra real nesta sessão.
- O Dockerfile principal continua sendo o caminho do compose/host Docker. O deploy nativo Vertra usa os runtimes Bun/Go do template, não esse Dockerfile.
