# Contributing to TALOS

<p><b>English</b> · <a href="#português">Português</a></p>

Thanks for helping. This is TALOS's official repository, and anyone can fork it and send a pull request. What lands
here reaches every TALOS server that updates. How it sits above each company's own fork is in
[docs/adr/doug-0044-talos-official-repo.md](../docs/adr/doug-0044-talos-official-repo.md).

## The path of a pull request

1. **Fork this repository** (the Fork button at the top of the page). Pull requests come from your fork.
2. **Clone your fork and make a branch** from `main`:
   ```sh
   git clone https://github.com/<your-user>/talos.git && cd talos
   git remote add upstream https://github.com/TALOSAPP/talos.git
   git switch -c fix-something
   ```
3. **Make the change, with tests.** The engineering rules are in [CLAUDE.md](../CLAUDE.md), for people and coding
   agents alike: PostgreSQL is the only required dependency, every tenant-owned table has `org_id`, keys never reach a
   client, environment variables live only in `packages/config/src/schema.ts`, and committed migrations never change.
4. **Run the checks** before you open the pull request:
   ```sh
   bun install
   bun run typecheck && bun run lint && bun run check:boundaries
   bun test path/to/file.test.ts   # the tests of what you changed, one file at a time
   ```
   Tests run on in-memory PGlite with a fake model provider: no `.env`, no Docker, no network.
5. **Sign off every commit** with `git commit -s`. It adds the line `Signed-off-by: Your Name <you@example.com>`,
   which says you have the right to send this code under the project's license
   ([Developer Certificate of Origin](https://developercertificate.org)). Forgot? `git rebase --signoff upstream/main`,
   then `git push --force-with-lease`.
6. **Open the pull request** from your branch to `main` of `TALOSAPP/talos`. Say what changed and why, and how you
   tested it. GitHub may hold your pull request's CI until a maintainer approves the run; maintainers review and merge.

## Run it locally

You need [Bun](https://bun.sh) (the version in `packageManager` in `package.json`) and a PostgreSQL 15 or newer
database with the pgvector extension, of its own: never a production one.

```sh
bun install
cp .env.example .env   # set DATABASE_URL and TALOS_SECRET (openssl rand -base64 48)
bun run dev
```

The server listens on port 3000 and the web app on http://localhost:5173. The first account you create owns the
instance. More in [CONTRIBUTING.md](../CONTRIBUTING.md) at the root and in [SELF_HOSTING.md](../SELF_HOSTING.md).

## What goes where

- **Good for everyone** (a fix, a feature, a template, a bot, a translation): a pull request here.
- **Only your company's** (your brand, a client, an integration nobody else uses): in your own fork, or behind an
  environment variable or a folder in `clients/` (docs/adr/doug-0032-client-code.md), off for everyone else.
- **A problem that comes from the original project** (agentes.chat): it can come here too; when it makes sense, we
  take it there.

## License

TALOS is AGPL-3.0 (see [LICENSE](../LICENSE), and [NOTICE](../NOTICE) for where it comes from). Your contribution
comes in under the same license, with your sign-off on every commit (step 5). `CLA.md` at the root is the original
project's agreement and does not apply to pull requests here.

## Questions and security

Questions go in [issues](https://github.com/TALOSAPP/talos/issues) or to [dev@talos.app](mailto:dev@talos.app).
Security problems never go in a public issue: see [SECURITY.md](../SECURITY.md).

---

## Português

Obrigado por ajudar. Este é o repositório oficial do TALOS, e qualquer pessoa pode fazer um fork e mandar um PR. O
que entra aqui chega a todo servidor do TALOS que se atualiza. Como ele se encaixa acima do fork de cada empresa está
em [docs/adr/doug-0044-talos-official-repo.md](../docs/adr/doug-0044-talos-official-repo.md).

### O caminho de um PR

1. **Faça um fork** deste repositório (botão Fork, no alto da página). Os PRs vêm do seu fork.
2. **Clone o seu fork e crie um branch** a partir do `main`:
   ```sh
   git clone https://github.com/<seu-usuario>/talos.git && cd talos
   git remote add upstream https://github.com/TALOSAPP/talos.git
   git switch -c corrige-algo
   ```
3. **Faça a mudança com testes.** As regras de engenharia estão em [CLAUDE.md](../CLAUDE.md) (vale para pessoas e para
   agentes de código): PostgreSQL é a única dependência obrigatória, toda tabela de um workspace tem `org_id`, chaves
   nunca vão para o cliente, variáveis de ambiente só em `packages/config/src/schema.ts`, migração commitada não muda.
4. **Rode as verificações** antes de abrir o PR:
   ```sh
   bun install
   bun run typecheck && bun run lint && bun run check:boundaries
   bun test caminho/do/arquivo.test.ts   # os testes do que você mudou, um arquivo por vez
   ```
   Os testes rodam no PGlite em memória, com um provedor de modelo falso: sem `.env`, sem Docker, sem rede.
5. **Assine cada commit** com `git commit -s`. Isso põe a linha `Signed-off-by: Seu Nome <seu@email>`, que diz que
   você tem o direito de mandar esse código sob a licença do projeto
   ([Developer Certificate of Origin](https://developercertificate.org)). Esqueceu? `git rebase --signoff upstream/main`
   e `git push --force-with-lease`.
6. **Abra o PR** do seu branch para o `main` de `TALOSAPP/talos`. Diga o que mudou e por quê, e como testou. O
   GitHub pode segurar a CI do seu PR até um mantenedor aprovar; a revisão e o merge são dos mantenedores.

### Rodar na sua máquina

Você precisa do [Bun](https://bun.sh) (a versão do `packageManager` no `package.json`) e de um PostgreSQL 15 ou mais
novo com a extensão pgvector, só para desenvolvimento: nunca um de produção.

```sh
bun install
cp .env.example .env   # preencha DATABASE_URL e TALOS_SECRET (openssl rand -base64 48)
bun run dev
```

O servidor escuta na porta 3000 e o app web em http://localhost:5173. A primeira conta criada é a dona da instância.
Mais no [CONTRIBUTING.md](../CONTRIBUTING.md) da raiz e no [SELF_HOSTING.md](../SELF_HOSTING.md) (em inglês).

### O que vai para onde

- **Serve para todo mundo** (correção, recurso, template, bot, tradução): PR aqui.
- **Só da sua empresa** (marca, cliente, uma integração que ninguém mais usa): no seu próprio fork, ou atrás de uma
  variável de ambiente ou de uma pasta em `clients/` (docs/adr/doug-0032-client-code.md), desligado para os outros.
- **Problema que vem do projeto de origem** (agentes.chat): pode vir aqui também; quando fizer sentido, levamos ao
  projeto de lá.

### Licença

O TALOS é AGPL-3.0 (veja [LICENSE](../LICENSE) e [NOTICE](../NOTICE), que diz de onde ele vem). A sua contribuição
entra sob a mesma licença, com a sua assinatura em cada commit (passo 5). O `CLA.md` da raiz é um contrato do projeto
de origem e não vale para PRs daqui.

### Dúvidas e segurança

Dúvidas vão nas [issues](https://github.com/TALOSAPP/talos/issues) ou para [dev@talos.app](mailto:dev@talos.app).
Problemas de segurança nunca vão numa issue pública: veja o [SECURITY.md](../SECURITY.md).
