import type { ContentScriptContext } from '#imports';
import ReactDOM from 'react-dom/client';
import type { Provider, RepoRef } from '../common';
import { onTokensChanged } from '../logic/settings';
import { Panel } from './Panel';
export interface AnchorAdapter {
  findAnchor(repo: RepoRef): Element | null;
  waitForAnchor(repo: RepoRef, signal: AbortSignal): Promise<Element | null>;
}

interface ActiveUi {
  remove: () => void;
  isPinned: () => boolean;
  attach: () => void;
}

let active: ActiveUi | null = null;
let pendingMount: AbortController | null = null;
let sidebarObserver: MutationObserver | null = null;
let stopTokenWatch: (() => void) | null = null;

export async function mountPanel(
  ctx: ContentScriptContext,
  provider: Provider,
  anchor: AnchorAdapter,
  url: URL,
): Promise<void> {
  unmountPanel();
  pendingMount = new AbortController();
  const { signal } = pendingMount;

  if (!ctx.isValid) return;

  const repo = provider.parseRepoUrl(url);
  if (!repo) return;

  // A sign-in or expired token changes what the panel can show without a page reload.
  stopTokenWatch = onTokensChanged(() => {
    void mountPanel(ctx, provider, anchor, new URL(location.href));
  });

  const found = await anchor.waitForAnchor(repo, signal);
  if (!found || signal.aborted || !ctx.isValid) return;

  let root: ReactDOM.Root | null = null;

  const ui = await createShadowRootUi(ctx, {
    name: 'amplified-stats-panel',
    position: 'inline',
    anchor: () => anchor.findAnchor(repo),
    append: 'after',
    onMount(container) {
      root ??= ReactDOM.createRoot(container);
      root.render(<Panel repo={repo} />);
      return root;
    },
    onRemove() {
      root?.unmount();
      root = null;
    },
  });

  if (signal.aborted || !ctx.isValid) {
    ui.remove();
    return;
  }
  let anchoredTo: Element | null = null;

  const state: ActiveUi = {
    remove: () => ui.remove(),
    isPinned: () =>
      anchoredTo !== null &&
      anchoredTo.isConnected &&
      anchoredTo.nextElementSibling === ui.shadowHost,
    attach: () => {
      if (!anchor.findAnchor(repo)) return;
      try {
        ui.mount();
        anchoredTo = ui.shadowHost.previousElementSibling;
      } catch (error) {
        console.warn('[amplified-stats] anchor vanished while mounting', error);
        anchoredTo = null;
      }
    },
  };

  active = state;
  state.attach();

  sidebarObserver = new MutationObserver(() => {
    if (!active) return;
    if (!provider.parseRepoUrl(new URL(location.href))) {
      unmountPanel();
      return;
    }

    if (!active.isPinned()) active.attach();
  });
  sidebarObserver.observe(document.body, { childList: true, subtree: true });
}

export function unmountPanel() {
  pendingMount?.abort();
  pendingMount = null;
  stopTokenWatch?.();
  stopTokenWatch = null;
  sidebarObserver?.disconnect();
  sidebarObserver = null;
  active?.remove();
  active = null;
}
