// Runtime patch for pixi-spine TransformMode.NoScale zero-determinant reflection bug.
// In Bone.updateWorldTransformWith (NoScale), when a parent bone has scale 0 on one axis
// (e.g. X/Y controller rigs where scaleX=0 or scaleY=0), `det = f*g - u*m` is 0, so with
// `yDown=true`, `0 < 0 !== true` evaluates true and erroneously flips the child's axis.

const BONE_PATCHED = Symbol('spNoScaleZeroDetPatched');
const SPINE_PATCHED = Symbol('spSpineNoScalePatched');

/**
 * Patch `Bone.prototype.updateWorldTransformWith` so `TransformMode.NoScale` does not
 * treat a degenerate (`det === 0`) parent matrix as reflected when `settings.yDown` is true.
 * Idempotent.
 * @param {any} BoneProto
 * @param {any} TransformMode
 * @param {any} settings
 * @returns {boolean}
 */
export function patchBonePrototype(BoneProto, TransformMode, settings) {
  if (!BoneProto || BoneProto[BONE_PATCHED] || typeof BoneProto.updateWorldTransformWith !== 'function') return false;
  const orig = BoneProto.updateWorldTransformWith;
  const NoScale = TransformMode?.NoScale ?? 3;

  BoneProto.updateWorldTransformWith = function updateWorldTransformWith(x, y, rotation, scaleX, scaleY, shearX, shearY) {
    if (this.parent != null && this.data?.transformMode === NoScale) {
      this.ax = x;
      this.ay = y;
      this.arotation = rotation;
      this.ascaleX = scaleX;
      this.ascaleY = scaleY;
      this.ashearX = shearX;
      this.ashearY = shearY;
      this.appliedValid = true;

      const s = this.parent;
      const a = this.matrix;
      const o = this.skeleton.scaleX;
      const d = settings?.yDown ? -this.skeleton.scaleY : this.skeleton.scaleY;
      const f = s.matrix.a;
      const u = s.matrix.c;
      const m = s.matrix.b;
      const g = s.matrix.d;
      a.tx = f * x + u * y + s.matrix.tx;
      a.ty = m * x + g * y + s.matrix.ty;

      const rad = (rotation * Math.PI) / 180;
      const cx = Math.cos(rad);
      const sx = Math.sin(rad);
      let w = (f * cx + u * sx) / o;
      let b = (m * cx + g * sx) / d;
      let p = Math.sqrt(w * w + b * b);
      if (p > 1e-5) p = 1 / p;
      w *= p;
      b *= p;
      p = Math.sqrt(w * w + b * b);
      const det = f * g - u * m;
      if (Math.abs(det) > 1e-7 && (det < 0) !== ((o < 0) !== (d < 0))) p = -p;

      const angle = Math.PI / 2 + Math.atan2(b, w);
      const ry = Math.cos(angle) * p;
      const my = Math.sin(angle) * p;
      const hr = (shearX * Math.PI) / 180;
      const lr = ((90 + shearY) * Math.PI) / 180;
      const T = Math.cos(hr) * scaleX;
      const k = Math.cos(lr) * scaleY;
      const R = Math.sin(hr) * scaleX;
      const I = Math.sin(lr) * scaleY;
      a.a = (w * T + ry * R) * o;
      a.c = (w * k + ry * I) * o;
      a.b = (b * T + my * R) * d;
      a.d = (b * k + my * I) * d;
      return;
    }
    return orig.call(this, x, y, rotation, scaleX, scaleY, shearX, shearY);
  };

  BoneProto[BONE_PATCHED] = true;
  return true;
}

/**
 * Wrap `PIXI.spine.Spine.prototype.createSkeleton` so every Spine runtime version's
 * Bone class gets `patchBonePrototype` on first instantiation. Idempotent.
 * @param {any} PIXI
 * @returns {boolean}
 */
export function installPixiSpinePatch(PIXI) {
  const SpineProto = PIXI?.spine?.Spine?.prototype;
  if (!SpineProto || SpineProto[SPINE_PATCHED] || typeof SpineProto.createSkeleton !== 'function') return false;
  const orig = SpineProto.createSkeleton;
  SpineProto.createSkeleton = function createSkeleton(spineData) {
    orig.call(this, spineData);
    const first = this.skeleton?.bones?.[0];
    if (first) patchBonePrototype(Object.getPrototypeOf(first), PIXI.spine.TransformMode, PIXI.spine.settings);
  };
  SpineProto[SPINE_PATCHED] = true;
  return true;
}
