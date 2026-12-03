import { data } from '../data.js';
import { registerImportedAssetWorker } from '../assetCache.js';
import { usePrefabPack } from './prefab/view.js';

const APP_STYLESHEET_RE = /href="(\/(?:fonts|css)\/[^"]+)"/g;

/**
 * Derive CSS variables for the active UI theme's 5-layer `bond_icon_view_item` ring & track colors.
 * @param {any} themePf
 * @returns {Record<string, string> | null}
 */
export function bondRingStyle(themePf) {
  const pfBondOn = themePf?.doc?.prefabs?.['bondicon/bond_icon_view_item'] ? themePf.sprite('bg_active') : '';
  const pfBondOff = pfBondOn ? themePf.sprite('bg_inactive') : '';
  const pfBondTrack = themePf?.doc?.prefabs?.['bondicon/bond_icon_view_item']?.children?.find((c) => c?.name === 'bg_total')?.image?.color || 'rgba(83,83,83,.8)';
  return pfBondOn && pfBondOff
    ? { '--pf-bond-on': `url("${pfBondOn}")`, '--pf-bond-off': `url("${pfBondOff}")`, '--pf-bond-track': pfBondTrack }
    : null;
}

/**
 * Subscribe to the active official UI theme's prefab pack and expose bond-ring styling props for a match root.
 * @param {string | null | undefined} uiTheme
 */
export function useMatchTheme(uiTheme) {
  const themePf = usePrefabPack(data.get('local')?.groups, uiTheme);
  const pfBondRings = bondRingStyle(themePf);
  return {
    themePf,
    pfBondRings,
    rootClass: pfBondRings ? 'gm--pf-bond' : '',
    bondsClass: pfBondRings ? 'gm__bonds--pf' : '',
    style: pfBondRings || null,
  };
}

/**
 * Shared client asset bootstrap for both the main app and standalone scenes (test scene).
 */
export function bootClientResources() {
  void registerImportedAssetWorker();
  data.load('assets').catch(() => {});
  data.load('local').catch(() => {});
}

/**
 * Defensive fallback when a standalone page (e.g. test-scene.html) is opened from a bare static server
 * that does not run `server/http/static.js` HTML composition: sync local stylesheets from `/index.html`.
 */
export async function ensureAppStyles() {
  const doc = globalThis.document;
  if (!doc || typeof doc.querySelector !== 'function') return;
  if (doc.querySelector('link[href="/css/ui-theme.css"]')) return;
  if (typeof globalThis.fetch !== 'function') return;
  try {
    const res = await globalThis.fetch('/index.html', { cache: 'no-cache' });
    if (!res.ok) return;
    const html = await res.text();
    const anchor = doc.querySelector('link[href="/css/screens/test-scene.css"]');
    const head = doc.head || anchor?.parentNode;
    if (!head) return;
    for (const m of html.matchAll(APP_STYLESHEET_RE)) {
      const href = m[1];
      if (!href || doc.querySelector(`link[href="${href}"]`)) continue;
      const link = doc.createElement('link');
      link.rel = 'stylesheet';
      link.href = href;
      if (anchor && anchor.parentNode === head) head.insertBefore(link, anchor);
      else head.appendChild(link);
    }
  } catch { /* fallback styles already exist when index.html cannot be read */ }
}
