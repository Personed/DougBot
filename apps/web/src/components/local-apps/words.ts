import { errorText } from "@talos/client/lib/errors";
import { useTranslation } from "react-i18next";

/**
 * Copy for Mini-apps (docs/adr/doug-0133-mini-apps.md), in Portuguese and English with English fallback.
 * All user-facing strings keep the TALOS brand and avoid semicolons.
 */
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const en = {
  title: "Mini-apps",
  subtitle: "Custom interactive apps saved from chat pages and blocks",
  saveAsApp: "Save as app",
  saving: "Saving...",
  openApp: "Open app",
  openInWorkspace: "Open",
  openWindow: "Open in window",
  openChat: "Go to chat",
  back: "Back",
  rename: "Rename",
  renameHint: "Click to rename",
  saveName: "Save name",
  savedName: "Name updated",
  remove: "Remove",
  removed: (name: string) => `${name} removed`,
  undo: "Undo",
  restored: "App restored",
  installApp: "Install app",
  uninstallApp: "Uninstall app",
  installed: "App installed in applications",
  uninstalled: "App uninstalled from applications",
  addToDesktop: "Add to Desktop",
  removeFromDesktop: "Remove from Desktop",
  addedToDesktop: "Shortcut added to Desktop",
  removedFromDesktop: "Shortcut removed from Desktop",
  search: "Search mini-apps",
  clearSearch: "Clear search",
  filterLabel: "Filter mini-apps",
  moreActions: "More actions",
  tabs: {
    all: "All",
    saved: "Saved",
    samples: "Samples",
  },
  badges: {
    sample: "Sample",
    saved: "Saved",
    pinned: "Pinned",
    installed: "Installed",
    desktop: "Desktop",
  },
  empty: {
    allTitle: "No mini-apps yet",
    allText: "Save any HTML page or interactive block from chat as its own app.",
    filteredTitle: "Nothing found",
    filteredText: "Try another word or clear the filters.",
    reset: "Clear filters",
  },
  versions: {
    label: "Version",
    latest: "Latest",
    revision: (rev: number) => `v${rev}`,
    pin: "Pin this version",
    unpin: "Follow latest",
    pinnedToast: (rev: number) => `Pinned to v${rev}`,
    unpinnedToast: "Following latest version",
  },
  connectors: {
    label: (n: number) => plural(n, "connector", "connectors"),
    title: "Connected apps available",
    note: "Credentials stay on the TALOS server. Calls only run tools you authorized.",
  },
  frame: {
    loading: "Loading mini-app...",
    failed: "Could not load this mini-app.",
    sourceDeleted: "The original chat block was deleted, but this saved copy keeps running.",
    notFoundTitle: "Mini-app not found",
    notFoundText: "It may have been removed from this workspace.",
    backToApps: "See mini-apps",
    disabledTitle: "Mini-apps are turned off",
    disabledText: "This server does not have installable mini-apps enabled.",
  },
  meta: {
    sample: "Workspace sample",
    count: (n: number) => plural(n, "mini-app", "mini-apps"),
  },
};

const pt: typeof en = {
  title: "Mini-apps",
  subtitle: "Aplicativos próprios salvos a partir de páginas e blocos do chat",
  saveAsApp: "Salvar como app",
  saving: "Salvando...",
  openApp: "Abrir app",
  openInWorkspace: "Abrir",
  openWindow: "Abrir em janela",
  openChat: "Ir para o chat",
  back: "Voltar",
  rename: "Renomear",
  renameHint: "Clique para renomear",
  saveName: "Salvar nome",
  savedName: "Nome atualizado",
  remove: "Remover",
  removed: (name: string) => `${name} removido`,
  undo: "Desfazer",
  restored: "App restaurado",
  installApp: "Instalar app",
  uninstallApp: "Desinstalar app",
  installed: "App instalado nos aplicativos",
  uninstalled: "App removido dos aplicativos",
  addToDesktop: "Adicionar à Área de Trabalho",
  removeFromDesktop: "Remover da Área de Trabalho",
  addedToDesktop: "Atalho criado na Área de Trabalho",
  removedFromDesktop: "Atalho removido da Área de Trabalho",
  search: "Buscar mini-apps",
  clearSearch: "Limpar busca",
  filterLabel: "Filtrar mini-apps",
  moreActions: "Mais ações",
  tabs: {
    all: "Todos",
    saved: "Salvos",
    samples: "Exemplos",
  },
  badges: {
    sample: "Exemplo",
    saved: "Salvo",
    pinned: "Fixada",
    installed: "Instalado",
    desktop: "Área de Trabalho",
  },
  empty: {
    allTitle: "Nenhum mini-app ainda",
    allText: "Salve qualquer página HTML ou bloco interativo do chat como um app próprio.",
    filteredTitle: "Nada encontrado",
    filteredText: "Tente outra palavra ou limpe os filtros.",
    reset: "Limpar filtros",
  },
  versions: {
    label: "Versão",
    latest: "Mais recente",
    revision: (rev: number) => `v${rev}`,
    pin: "Fixar nesta versão",
    unpin: "Seguir mais recente",
    pinnedToast: (rev: number) => `Fixado na v${rev}`,
    unpinnedToast: "Seguindo a versão mais recente",
  },
  connectors: {
    label: (n: number) => plural(n, "conector", "conectores"),
    title: "Apps conectados liberados",
    note: "As credenciais ficam no servidor do TALOS. As chamadas só rodam ferramentas que você autorizou.",
  },
  frame: {
    loading: "Carregando mini-app...",
    failed: "Não foi possível carregar este mini-app.",
    sourceDeleted: "O bloco original no chat foi apagado, mas esta cópia salva continua ativa.",
    notFoundTitle: "Mini-app não encontrado",
    notFoundText: "Ele pode ter sido removido deste workspace.",
    backToApps: "Ver mini-apps",
    disabledTitle: "Mini-apps desativados",
    disabledText: "Este servidor não está com os mini-apps instaláveis ativados.",
  },
  meta: {
    sample: "Exemplo do workspace",
    count: (n: number) => plural(n, "mini-app", "mini-apps"),
  },
};

export type LocalAppsWords = typeof en;

export function localAppsWords(lang?: string): LocalAppsWords {
  return lang?.toLowerCase().startsWith("pt") ? pt : en;
}

export function useLocalAppsWords(): LocalAppsWords {
  const { i18n } = useTranslation();
  return localAppsWords(i18n.language);
}

export function useLocalAppError() {
  const { t, i18n } = useTranslation();
  return (error: unknown) => errorText(t, error, i18n.language);
}
