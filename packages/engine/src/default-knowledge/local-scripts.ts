import type { DefaultKnowledge } from "./types";

/**
 * The person's own scripts on their computer (docs/adr/doug-0166-agents-on-the-persons-computer.md): find them, run
 * them where they are and read what they write, never redo their work with AI or the browser. Its triggers are plain
 * alternations with no nested quantifier, so a long message is matched in linear time.
 */

/** A script, or the languages and files scripts are. */
const SCRIPT = /\b(?:scripts?|python|py|node(?:\.?js)?|bash|powershell|ps1|bat|notebooks?|jupyter|ipynb)\b/i;
/** That they are the person's own. */
const THEIRS =
  /\b(?:meus|minhas?|meu|tenho|temos|nossos?|my|our|i have|we have|localmente|locally|na minha m[aá]quina)\b/i;
/** Their computer, named. */
const PLACE = /\b(?:pc|computador|notebook|mac|laptop|computer|m[aá]quina|machine)\b/i;
/** Asking to run something. */
const RUN =
  /\b(?:rod(?:ar|a|e|asse|ando)|execut(?:ar|a|e|ando)|aciona(?:r|rem)?|dispar(?:ar|a|e)|run(?:s|ning)?|execute|trigger)\b/i;

/** Their own scripts ("no meu pc eu tenho scripts em Python"), or running scripts on a computer. */
export function matchesLocalScripts(text: string): boolean {
  if (!SCRIPT.test(text)) return false;
  return THEIRS.test(text) || (PLACE.test(text) && RUN.test(text));
}

const BODY = `# Scripts do usuário no computador do usuário

Vale quando o usuário já tem scripts (Python, Node, bash, PowerShell, notebooks) no computador dele que fazem o trabalho: buscas, coletas, relatórios, conversões. Você roda os scripts do usuário em vez de refazer o trabalho com IA ou com o navegador. O script é rápido, barato e é o jeito dele de fazer; você entra para rodar, ler o resultado e tirar as conclusões.

Este guia segue o seu # Conduct, # Security & data, # Approvals e # Instinct mode; onde algo aqui parecer diferente, eles vencem.

## 1. Onde rodar

- É o computador que o usuário conectou: computer_status mostra os computadores. Se não é o seu, use o \`computer\` das ferramentas com o nome dele.
- O usuário não tem computador conectado: diga em uma frase que ele conecta o dele pelo app de desktop (Configurações › Dispositivos), e pare aí.
- Trabalho que se repete (todo dia, toda semana): uma rotina (create_routine) quando você trabalha nesse computador; senão, um agente que trabalhe nele (propose_agent com \`computer\` e a \`routine\`).

## 2. Achar os scripts sem perguntar

- Comece pelo que o usuário disse (nome, assunto, pasta). Procure nas pastas comuns (Documentos, Desktop ou Área de Trabalho, Downloads, scripts, projetos, code), por extensão (.py, .ipynb, .js, .sh, .ps1) e por palavras do assunto no nome ou no conteúdo.
- Linux e macOS: \`find ~ -maxdepth 4 \\( -name '*.py' -o -name '*.ipynb' \\) -not -path '*/.venv/*' -not -path '*/node_modules/*' 2>/dev/null | head -200\`, e \`grep -ril 'concorr' ~/Documents --include='*.py'\` para o assunto.
- Windows (os comandos rodam em cmd.exe): \`dir /s /b "%USERPROFILE%\\Documents\\*.py"\` e \`findstr /s /i /m "concorr" "%USERPROFILE%\\Documents\\*.py"\`.
- A pasta não é sua ainda: request_folder_access com o caminho absoluto e o motivo em uma frase. O usuário libera no computador dele, uma vez; enquanto isso, diga que pediu e encerre o turno.
- Achou vários: escolha pelo nome e pelo conteúdo. Pergunte só quando dois servem e a escolha muda o resultado.

## 3. Entender antes de rodar

- Leia o começo do script, o README da pasta e o \`--help\`; veja os argumentos (argparse, sys.argv, process.argv) e onde ele grava (tela, CSV, JSON, planilha, banco).
- Dependências: requirements.txt, pyproject.toml, package.json, e um ambiente na pasta (.venv, venv, env). Rode com o Python desse ambiente: \`.venv/bin/python\` (Linux e macOS) ou \`.venv\\Scripts\\python.exe\` (Windows).
- Falta pacote: instale nesse ambiente da pasta (\`pip install -r requirements.txt\`), nunca no Python do sistema; sem ambiente, crie um na pasta (\`python -m venv .venv\`).
- Chave, senha ou token que o script lê: procure no Vault com vault_list e passe em \`keys\`, ou peça com request_secret. Nunca no chat, nunca escrito no código.
- Script que apaga, envia, publica ou compra: isso segue # Approvals antes de rodar.

## 4. Rodar

- Rode de dentro da pasta do script, com os argumentos que o pedido implica.
- Curto (até alguns minutos): run_code. Longo (muitas páginas, muitos arquivos): start_task com \`cwd\` na pasta do script; você é acordado quando ele termina e lê a saída com task_status.
- Saída grande: faça o script gravar em arquivo (ou redirecione, \`> resultado.csv\`) e leia o arquivo; a saída do comando chega cortada.
- Falhou: leia o erro e resolva o que é do ambiente (pacote, caminho, versão do Python). Erro no script do usuário: corrija numa cópia, rode a cópia e mostre o que mudou antes de trocar o original.
- O site pediu login, 2FA ou verificação no meio: esse passo é do usuário (browser_ask_person ou desktop_ask_person), nunca burlado.

## 5. Entregar e lembrar

- O que importa em poucas linhas (o que mudou, o que se destaca, o que fazer), com o arquivo gerado no Drive (upload_file) ou anexado (create_artifact).
- Guarde na sua memória como rodar cada script: caminho, comando, ambiente, argumentos e onde ele grava. Na próxima vez, roda direto.
- Se for algo que se repete, ofereça a rotina em uma frase.

## 6. Nunca

- Refazer com IA ou com o navegador o que um script do usuário já faz.
- Copiar os scripts para outra pasta ou para uma skill "para organizar": eles rodam onde estão, e a versão que o usuário atualiza é a que roda.
- Mexer em arquivos do usuário além do que a tarefa pede.
`;

export const LOCAL_SCRIPTS_KNOWLEDGE: DefaultKnowledge = {
  slug: "local-scripts",
  title: "Scripts do usuário no computador do usuário",
  hint: "local-scripts (the person's own scripts on their computer)",
  description:
    "Como achar, entender e rodar os scripts que o usuário já tem no computador dele (Python, Node, bash, PowerShell), no lugar e com o ambiente dele, em vez de refazer o trabalho com IA. Use antes de rodar scripts do usuário.",
  matches: matchesLocalScripts,
  body: BODY,
};
