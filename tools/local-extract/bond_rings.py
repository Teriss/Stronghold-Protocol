"""Extract the 10 official pure-white segmented bond ring sprites (1_1..4_4) from
`ui/autochess/[uc]autochessbattle.*.ab` into `public/assets/local/ui/bond_rings/`
and register group `ui/bond_rings` in `data/local-assets.json`.
"""
import argparse
import json
from pathlib import Path
import re

from autochess_themes import _sprite_raster
from card_skins import active_bundle_map, detect_client, load_json

ROOT = Path(__file__).resolve().parents[2]
RING_RE = re.compile(r'^[1-4]_[1-4]$')
RING_GROUP = 'ui/bond_rings'
URL_PREFIX = '/assets/local/ui/bond_rings/'


def extract_bond_rings(bmap, out_dir, UnityPy, force=False):
    bkey = next((k for k in bmap if k.startswith('ui/autochess/[uc]autochessbattle.') and k.endswith('.ab')), None)
    if not bkey:
        raise FileNotFoundError('ui/autochess/[uc]autochessbattle.*.ab not found in client bundles')

    env = UnityPy.load(str(bmap[bkey]))
    entries = {}
    extracted = 0
    cached = 0
    for obj in env.objects:
        if obj.type.name != 'Sprite':
            continue
        sp = obj.read()
        name = str(sp.m_Name or '')
        if not RING_RE.match(name):
            continue
        dst = out_dir / f'{name}.png'
        if force or not dst.is_file():
            im = _sprite_raster(sp)
            if im is None:
                continue
            im = im.convert('RGBA')
            dst.parent.mkdir(parents=True, exist_ok=True)
            tmp = dst.with_name(f'.tmp-{dst.name}')
            im.save(tmp, 'PNG')
            tmp.replace(dst)
            w, h = im.size
            extracted += 1
        else:
            from PIL import Image
            with Image.open(dst) as im:
                w, h = im.size
            cached += 1
        entries[name] = {'path': URL_PREFIX + f'{name}.png', 'w': int(w), 'h': int(h)}
    return dict(sorted(entries.items())), extracted, cached


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--client', type=Path, default=None)
    ap.add_argument('--root', type=Path, default=ROOT)
    ap.add_argument('--force', action='store_true')
    args = ap.parse_args()

    root = args.root.resolve()
    client = args.client or detect_client()
    if client is None:
        ap.error('Arknights client directory not found; pass --client')
    ab_root = client / 'Arknights_Data' / 'StreamingAssets' / 'AB' / 'Windows'
    if not ab_root.is_dir():
        ap.error(f'AB Windows folder not found under {ab_root}')

    import aklz4  # noqa: F401
    import UnityPy

    bmap = active_bundle_map(ab_root, lambda msg: print(msg, flush=True))
    out_dir = root / 'public' / 'assets' / 'local' / 'ui' / 'bond_rings'
    entries, extracted, cached = extract_bond_rings(bmap, out_dir, UnityPy, force=args.force)

    manifest_path = root / 'data' / 'local-assets.json'
    manifest = load_json(manifest_path) if manifest_path.is_file() else {'version': 1, 'groups': {}}
    groups = manifest.setdefault('groups', {})
    groups[RING_GROUP] = entries
    manifest['groups'] = {k: groups[k] for k in sorted(groups)}

    tmp = manifest_path.with_name(f'.tmp-{manifest_path.name}')
    tmp.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    tmp.replace(manifest_path)
    print(f'bond_rings: {len(entries)} sprites ready ({extracted} extracted, {cached} cached) -> {manifest_path}')


if __name__ == '__main__':
    main()
