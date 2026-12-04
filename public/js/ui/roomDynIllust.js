// Live Spine 3.8 renderer for official dynamic operator illustrations (`arts/dynchars/*.ab`) on waiting-room seat cards.
// Matches `AutoChessRoomPlayerCardView.Render` -> `LoadChrIllustDevicely` + `SafeActivate(..., allowMulti: true)`
// inside `player_solt_item_room.prefab/panel_player/group_char` (232x458 viewport, root pos (0,-39), scale 0.725).

import { useEffect, useRef, useState } from '../../vendor/hooks.module.js';
import { html } from './components.js';
import { ensurePixi } from '../render/app/pixi.js';
import { loadImageElement, loadSpineData } from '../assets.js';

export const ROOM_VIEWPORT = Object.freeze({
  w: 232,
  h: 458,
  rootX: 0,
  rootY: -39,
  rootScale: 0.725,
});

/**
 * Compute exact PixiJS Spine position and scale inside a `(viewW, viewH)` seat-art box
 * from an extracted `dynIllust` descriptor.
 * @param {any} dynIllust
 * @param {number} viewW
 * @param {number} viewH
 * @returns {{ x: number, y: number, scaleX: number, scaleY: number } | null}
 */
export function dynIllustTransform(dynIllust, viewW, viewH) {
  if (!dynIllust || !(viewW > 0) || !(viewH > 0)) return null;
  const cameraSize = Number(dynIllust.cameraSize);
  const skelScale = Number(dynIllust.skelScale);
  const adj = dynIllust.adjust;
  if (!(cameraSize > 0) || !(skelScale > 0) || !adj || !(adj.w > 0) || !(adj.h > 0)) return null;
  const lx = Number(dynIllust.localPos?.[0] ?? 0);
  const ly = Number(dynIllust.localPos?.[1] ?? 0);
  const lsx = Number(dynIllust.localScale?.[0] ?? 1);
  const lsy = Number(dynIllust.localScale?.[1] ?? 1);
  if (!Number.isFinite(lx) || !Number.isFinite(ly) || !Number.isFinite(lsx) || !Number.isFinite(lsy)) return null;

  const k = Math.max(viewW / ROOM_VIEWPORT.w, viewH / ROOM_VIEWPORT.h);
  const rawW = ROOM_VIEWPORT.rootScale * adj.w;
  const rawH = ROOM_VIEWPORT.rootScale * adj.h;
  const unitPxX = rawW / (2 * cameraSize);
  const unitPxY = rawH / (2 * cameraSize);
  const uiX = ROOM_VIEWPORT.rootX + ROOM_VIEWPORT.rootScale * adj.x + lx * unitPxX;
  const uiY = ROOM_VIEWPORT.rootY + ROOM_VIEWPORT.rootScale * adj.y + ly * unitPxY;

  return {
    x: viewW * 0.5 + uiX * k,
    y: viewH * 0.5 - uiY * k,
    scaleX: skelScale * lsx * unitPxX * k,
    scaleY: skelScale * lsy * unitPxY * k,
  };
}

function pickIdleClip(spineData) {
  const anims = Array.isArray(spineData?.animations) ? spineData.animations : [];
  const names = anims.map((a) => a?.name).filter(Boolean);
  if (!names.length) return null;
  const exactIdle = names.find((n) => /^idle$/i.test(n));
  if (exactIdle) return exactIdle;
  const hasIdle = names.find((n) => /idle/i.test(n));
  if (hasIdle) return hasIdle;
  const def = names.find((n) => /^default$/i.test(n));
  if (def) return def;
  return names.find((n) => !/^(?:start|interact|special)/i.test(n)) || names[0];
}

function reducedMotionOn() {
  try { return !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches; } catch { return false; }
}

/**
 * Live WebGL Spine overlay for dynamic operator skins on waiting-room seat cards.
 * Renders over the static `roomPortrait` poster and fades in once the first Spine frame is drawn.
 */
export function RoomDynIllust({ dynIllust }) {
  const hostRef = useRef(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    setReady(false);
    const host = hostRef.current;
    if (!host || !dynIllust || reducedMotionOn()) return undefined;

    let dead = false;
    let app = null;
    let actor = null;
    let observer = null;
    let rafId = 0;

    const layout = () => {
      if (!app || !actor || !host) return;
      const w = Math.max(1, host.clientWidth);
      const h = Math.max(1, host.clientHeight);
      if (Math.abs(app.screen.width - w) >= 1 || Math.abs(app.screen.height - h) >= 1) {
        app.renderer.resize(w, h);
      }
      const tr = dynIllustTransform(dynIllust, w, h);
      if (tr) {
        actor.position.set(tr.x, tr.y);
        actor.scale.set(tr.scaleX, tr.scaleY);
      }
    };

    const onVisibility = () => {
      if (!app?.ticker) return;
      if (document.hidden) app.ticker.stop();
      else app.ticker.start();
    };

    (async () => {
      try {
        const PIXI = await ensurePixi();
        if (dead || !PIXI?.spine?.Spine) return;
        const [data] = await Promise.all([
          loadSpineData(dynIllust),
          dynIllust.bg ? loadImageElement(dynIllust.bg).catch(() => null) : null,
        ]);
        if (dead || !host.isConnected) return;

        const width = Math.max(1, host.clientWidth || ROOM_VIEWPORT.w);
        const height = Math.max(1, host.clientHeight || ROOM_VIEWPORT.h);
        app = new PIXI.Application({
          width,
          height,
          backgroundAlpha: 0,
          antialias: true,
          resolution: Math.min(globalThis.devicePixelRatio || 1, 2),
          autoDensity: true,
        });
        const view = app.view;
        view.style.width = '100%';
        view.style.height = '100%';
        view.style.display = 'block';
        view.style.pointerEvents = 'none';
        view.setAttribute('aria-hidden', 'true');
        host.appendChild(view);

        actor = new PIXI.spine.Spine(data);
        actor.autoUpdate = true;
        const animSet = new Set((Array.isArray(data?.animations) ? data.animations : []).map((a) => a?.name).filter(Boolean));
        const clip = pickIdleClip(data);
        if (clip) actor.state.setAnimation(0, clip, true);
        for (const extra of Array.isArray(dynIllust.extraTracks) ? dynIllust.extraTracks : []) {
          if (extra && Number.isInteger(extra.track) && extra.track >= 1 && animSet.has(extra.anim)) {
            actor.state.setAnimation(extra.track, extra.anim, true);
          }
        }
        if (clip || dynIllust.extraTracks?.length) {
          try { actor.update(0); } catch { /* wait for ticker */ }
        }
        app.stage.addChild(actor);
        layout();

        if (typeof ResizeObserver !== 'undefined') {
          observer = new ResizeObserver(() => layout());
          observer.observe(host);
        }
        document.addEventListener('visibilitychange', onVisibility);
        onVisibility();

        rafId = requestAnimationFrame(() => {
          if (!dead) setReady(true);
        });
      } catch {
        /* Fallback cleanly to the static roomPortrait <img> underneath. */
      }
    })();

    return () => {
      dead = true;
      if (rafId) cancelAnimationFrame(rafId);
      document.removeEventListener('visibilitychange', onVisibility);
      observer?.disconnect();
      observer = null;
      if (app) {
        const view = app.view;
        try { app.destroy(true, { children: true, texture: false, baseTexture: false }); }
        catch { /* already destroyed */ }
        view?.remove?.();
        app = null;
      }
      actor = null;
    };
  }, [dynIllust?.skel]);

  if (!dynIllust) return null;
  const bgStyle = dynIllust.bg
    ? { backgroundImage: `url("${dynIllust.bg}"), linear-gradient(180deg, #1f2222, #141616)` }
    : undefined;
  return html`<div ref=${hostRef} class=${`seat__dyn${ready ? ' is-ready' : ''}`} style=${bgStyle} aria-hidden="true"></div>`;
}
