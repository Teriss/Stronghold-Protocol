"""Extract all Arknights operator skins (every named `@` outfit plus obtainable operators' default `#1`/`#2`
appearances) into a standalone decoupled profile/seat-card catalog (`data/card-skins.json`) and
`public/assets/local/card-skins/`.

Reuses existing files already extracted under `public/assets/` and `public/assets/local/skins/` (via `data/assets.json`
and `data/local-skins.json`) whenever they exist on disk, so zero existing skin art or Spine models are duplicated.
"""
import argparse
from collections import defaultdict
import fnmatch
import hashlib
import json
from pathlib import Path
import re
import subprocess

import bundle_paths
from bundles import resource_index

ROOT = Path(__file__).resolve().parents[2]
URL_PREFIX = '/assets/local/card-skins/'
SAFE_PAGE = re.compile(r'[a-zA-Z0-9._-]+\.png\Z')
CHAR_ID_RE = re.compile(r'^char_[0-9]+_[A-Za-z0-9_]+$')
SKIN_ID_RE = re.compile(r'^[A-Za-z0-9_][A-Za-z0-9_@#+.-]{0,63}$')
DEFAULT_MODEL = 'DefaultSkin'
TIER_RE = re.compile(r'^TIER_([1-6])$')


def parse_rarity(raw):
    if isinstance(raw, int) and 1 <= raw <= 6:
        return raw
    m = TIER_RE.match(str(raw or ''))
    return int(m.group(1)) if m else 0


def safe_slug(text):
    digest = hashlib.sha256(str(text).encode('utf-8')).hexdigest()[:8]
    stem = re.sub(r'[^A-Za-z0-9._-]+', '-', str(text)).strip('._-').lower()[:48] or 'item'
    return f'{stem}-{digest}'


def load_json(path):
    return json.loads(Path(path).read_text(encoding='utf-8-sig'))


def detect_client():
    candidates = json.loads((Path(__file__).with_name('client-candidates.json')).read_text(encoding='utf-8'))
    for drive in candidates['windowsDrives']:
        for base in candidates['windowsBases']:
            for folder in candidates['gameFolders']:
                root = Path(f'{drive}:\\') / Path(*base) / folder
                if (root.joinpath(*candidates['abTail'])).is_dir():
                    return root
    return None


def find_latest_char_table(root):
    matches = sorted((root / '.cache').glob('gamedata*/excel/character_table.json'),
                     key=lambda p: p.stat().st_mtime, reverse=True)
    return matches[0] if matches else None


def public_file_exists(root, url):
    if not isinstance(url, str) or not url.startswith('/assets/'):
        return False
    p = root / 'public' / url.lstrip('/')
    return p.is_file()


def valid_spine_obj(root, sp):
    if not isinstance(sp, dict):
        return False
    if not public_file_exists(root, sp.get('skel')) or not public_file_exists(root, sp.get('atlas')):
        return False
    if not isinstance(sp.get('anims'), dict):
        return False
    texs = sp.get('textures')
    if isinstance(texs, list) and not all(public_file_exists(root, t) for t in texs):
        return False
    return True


def build_owners(char_table, patch_table):
    """Return { charId: { charName, appellation, rarity, obtainable } } including Amiya patch forms."""
    owners = {}
    for cid, rec in (char_table or {}).items():
        if not CHAR_ID_RE.match(cid) or not isinstance(rec, dict):
            continue
        prof = rec.get('profession')
        if prof in ('TOKEN', 'TRAP'):
            continue
        owners[cid] = {
            'charName': str(rec.get('name') or cid),
            'appellation': str(rec.get('appellation') or ''),
            'rarity': parse_rarity(rec.get('rarity')),
            'obtainable': not bool(rec.get('isNotObtainable')),
        }
    for cid, rec in ((patch_table or {}).get('patchChars') or {}).items():
        if not CHAR_ID_RE.match(cid) or not isinstance(rec, dict):
            continue
        base_name = str(rec.get('name') or cid)
        prof_label = {'WARRIOR': '近卫', 'MEDIC': '医疗'}.get(rec.get('profession'), '')
        owners[cid] = {
            'charName': f'{base_name}({prof_label})' if prof_label else base_name,
            'appellation': str(rec.get('appellation') or ''),
            'rarity': parse_rarity(rec.get('rarity')),
            'obtainable': True,
        }
    return owners


def build_jobs(skin_table, owners):
    """Collect all named `@` skins + obtainable `#1`/`#2` default appearances."""
    jobs = []
    for sid, rec in sorted((skin_table or {}).get('charSkins', {}).items()):
        if not isinstance(rec, dict) or not SKIN_ID_RE.match(sid):
            continue
        owner = rec.get('tmplId') or rec.get('charId')
        if not owner or not CHAR_ID_RE.match(owner):
            continue
        meta = owners.get(owner)
        if not meta:
            continue
        ds = rec.get('displaySkin') or {}
        if '@' in sid:
            name = ' '.join(str(ds.get('skinName') or '').split())
            if not name:
                continue
            group = ' '.join(str(ds.get('skinGroupName') or '').split())
            is_default = False
            stage = None
        else:
            if not meta['obtainable']:
                continue
            if sid.endswith('#2'):
                stage = 'E2'
                name = f'{meta["charName"]} · 精英二'
            elif sid.endswith('#1'):
                stage = 'E0'
                name = f'{meta["charName"]} · 初始'
            else:
                continue
            group = '默认服装'
            is_default = True
        sort_id = ds.get('sortId')
        jobs.append({
            'skinId': sid,
            'charId': owner,
            'charName': meta['charName'],
            'appellation': meta['appellation'],
            'rarity': meta['rarity'],
            'name': name,
            'group': group,
            'isDefault': is_default,
            'stage': stage,
            'avatarId': rec.get('avatarId') or None,
            'portraitId': rec.get('portraitId') or None,
            'modelId': None if is_default else ((rec.get('battleSkin') or {}).get('skinOrPrefabId') or None),
            'sortId': sort_id if isinstance(sort_id, (int, float)) else 1e9,
        })
    return jobs


def seed_existing_assets(jobs, root, assets_doc, local_skins_doc):
    """Populate avatar / portrait / roomPortrait / spine from existing files under public/ when valid."""
    base_chars = (assets_doc or {}).get('chars') or {}
    local_chars = (local_skins_doc or {}).get('chars') or {}

    for job in jobs:
        cid = job['charId']
        sid = job['skinId']
        if job['isDefault']:
            bc = base_chars.get(cid) or {}
            lc = local_chars.get(cid) or {}
            if job['stage'] == 'E2':
                av = bc.get('avatarE2') or bc.get('avatar')
                po = bc.get('portraitE2') or bc.get('portrait')
                rp = lc.get('roomPortraitE2') or lc.get('roomPortrait')
            else:
                av = bc.get('avatar')
                po = bc.get('portrait')
                rp = lc.get('roomPortrait')
            if public_file_exists(root, av):
                job['avatar'] = av
            if public_file_exists(root, po):
                job['portrait'] = po
            if public_file_exists(root, rp):
                job['roomPortrait'] = rp
            sp = (bc.get('spine') or {}).get('front')
            if valid_spine_obj(root, sp):
                job['spine'] = sp
        else:
            ls = ((local_chars.get(cid) or {}).get('skins') or {}).get(sid) or {}
            if public_file_exists(root, ls.get('avatar')):
                job['avatar'] = ls['avatar']
            if public_file_exists(root, ls.get('portrait')):
                job['portrait'] = ls['portrait']
            if public_file_exists(root, ls.get('roomPortrait')):
                job['roomPortrait'] = ls['roomPortrait']
            sp = (ls.get('spine') or {}).get('front')
            if valid_spine_obj(root, sp):
                job['spine'] = sp


def active_bundle_map(ab_root, log):
    """Build { logical_name_lower: Path } in memory without copying/symlinking bundles to temp."""
    base = Path(ab_root).resolve()
    hot = base.parents[2] / 'PersistentData' / 'Bundles'
    use_hot = False
    if base.parts[-3:] == ('StreamingAssets', 'AB', 'Windows') and (hot / 'hot_update_list.json').is_file() and (hot / 'persistent_res_list.json').is_file():
        current, active = resource_index(hot / 'hot_update_list.json')
        packaged, original = resource_index(base / 'hot_update_list.json')
        downloaded, installed = resource_index(hot / 'persistent_res_list.json')
        if current['versionId'][:17] >= packaged['versionId'][:17]:
            if (downloaded.get('manifestName'), downloaded.get('manifestVersion')) != (
                    current.get('manifestName'), current.get('manifestVersion')):
                raise ValueError('hot update and installed resource indexes disagree')
            use_hot = True
            original_logical = bundle_paths.logical_record_map(original)
            installed_logical = bundle_paths.logical_record_map(installed)
            bmap = {}
            updated = missing = 0
            for name, rec in active.items():
                src = None
                got = bundle_paths.lookup_record(installed, installed_logical, name)
                if got is not None and got.get('hash') == rec['hash']:
                    src = bundle_paths.resolve(hot, name)
                    if src is not None:
                        updated += 1
                if src is None:
                    got = bundle_paths.lookup_record(original, original_logical, name)
                    if got is not None and got.get('hash') == rec['hash']:
                        src = bundle_paths.resolve(base, name)
                if src is not None:
                    bmap[name.lower()] = src
                else:
                    missing += 1
            log(f'client bundles (in-memory): {packaged["versionId"]} + {current["versionId"]}; '
                f'{updated} downloaded, {len(bmap) - updated} packaged, {missing} unavailable')
            return bmap

    bmap = {}
    for folder in ('spritepack', 'chararts', 'skinpack'):
        d = base / folder
        if not d.is_dir():
            continue
        for p in d.glob('*.ab'):
            bmap[f'{folder}/{p.name}'.lower()] = p
    log(f'client bundles (base scan): {len(bmap)} bundles')
    return bmap


def extract_missing_sprites(bundle_map, jobs, out_dir, log, UnityPy):
    for slot, glob_pat in (('avatar', 'ui_char_avatar_*.ab'), ('portrait', 'char_portrait_*.ab')):
        wanted = defaultdict(list)
        for job in jobs:
            if job.get(slot):
                continue
            key = job.get(slot + 'Id')
            if isinstance(key, str) and key:
                wanted[key.lower()].append(job)
        if not wanted:
            log(f'{slot}: all {len(jobs)} entries already present')
            continue
        log(f'{slot}: searching {len(wanted)} missing sprite keys...')
        pat = f'spritepack/{glob_pat}'.lower()
        bundles = [p for k, p in sorted(bundle_map.items()) if fnmatch.fnmatch(k, pat)]
        for bundle in bundles:
            if not wanted:
                break
            try:
                env = UnityPy.load(str(bundle))
                for name, obj in env.container.items():
                    if obj.type.name != 'Sprite':
                        continue
                    key = name.rsplit('/', 1)[-1].removesuffix('.png').lower()
                    if key not in wanted:
                        continue
                    try:
                        img = obj.read().image.convert('RGBA')
                        rel_file = f'{slot}/{safe_slug(key)}.png'
                        target = out_dir / rel_file
                        target.parent.mkdir(parents=True, exist_ok=True)
                        img.save(target)
                        url = URL_PREFIX + rel_file
                        for job in wanted.pop(key):
                            job[slot] = url
                    except Exception as err:
                        log(f'warn {bundle.name} {key}: {err}')
            except Exception as err:
                log(f'warn {bundle.name}: {err}')
        if wanted:
            log(f'{slot}: {len(wanted)} keys not found in spritepacks')


def normalize_pages(out_dir, sub, group, atlas, atlas_pages):
    text = (out_dir / sub / atlas).read_text(encoding='utf-8')
    pages = atlas_pages(text)
    for i, page in enumerate(pages):
        if SAFE_PAGE.fullmatch(page):
            continue
        new = f'page-{i}-{hashlib.sha256(page.encode()).hexdigest()[:8]}.png'
        (out_dir / sub / page).replace(out_dir / sub / new)
        group[new] = {**group.pop(page), 'path': f'{URL_PREFIX}{sub}/{new}'}
        text = re.sub(r'^' + re.escape(page) + r'$', new, text, count=1, flags=re.M)
        pages[i] = new
    (out_dir / sub / atlas).write_text(text, encoding='utf-8', newline='\n')
    return [group[page]['path'] for page in pages]


def extract_front_spine(env, prefab_ref, sub, char_id, out_dir, log, atlas_pages, pick_spine_node, prefab_spine_nodes, write_spine, _text_bytes):
    prefab_obj = prefab_ref.deref()
    objects = prefab_obj.assets_file.objects
    nodes = prefab_spine_nodes(prefab_obj.read_typetree(), objects)
    front = next((n for n in nodes if n[0].lower() == 'front'), None)
    if front is None and any(n[0].lower() == 'spine' for n in nodes):
        front = pick_spine_node(nodes)
    if front is None:
        front = pick_spine_node(nodes)
    if not front:
        return None
    ref = front[2]
    sda = objects.get(ref['m_PathID']) if not ref.get('m_FileID') else None
    if sda is None:
        return None
    tree = sda.read_typetree()
    for ar in tree.get('atlasAssets') or []:
        aa = objects.get(ar['m_PathID']) if not ar.get('m_FileID') else None
        af = aa.read_typetree().get('atlasFile') if aa else None
        a = objects.get(af['m_PathID']) if af and not af.get('m_FileID') else None
        if a:
            if any(not re.fullmatch(r'[a-zA-Z0-9_# .\[\]-]+\.png', n) or n.startswith('.')
                   for n in atlas_pages(_text_bytes(a.read()).decode('utf-8', 'replace'))):
                raise ValueError('unexpected atlas page file name')
    folder = f'{sub}/front'
    group = {}
    write_spine(objects, tree, folder, char_id, out_dir, group, log)
    if folder not in group:
        return None
    files = group[folder]
    # write_spine emits '/assets/local/...' when given out_root=out_dir; rewrite to URL_PREFIX
    for val in files.values():
        if isinstance(val, dict) and isinstance(val.get('path'), str):
            rel = val['path'].removeprefix('/assets/local/')
            val['path'] = URL_PREFIX + rel
    skel = next((k for k in files if k.endswith('.skel')), None)
    if not skel:
        return None
    atlas = skel[:-5] + '.atlas'
    pages = normalize_pages(out_dir, folder, files, atlas, atlas_pages)
    entry = {'skel': files[skel]['path'], 'atlas': files[atlas]['path'], 'textures': pages}
    return entry, str(out_dir / folder / skel)


def extract_missing_spines(bundle_map, jobs, root, out_dir, node, log, UnityPy):
    from extract import _text_bytes, atlas_pages, pick_spine_node, prefab_spine_nodes, write_spine

    pending = []
    default_spine_by_char = {}
    for job in jobs:
        if job['isDefault'] and job.get('spine') and job['charId'] not in default_spine_by_char:
            default_spine_by_char[job['charId']] = job['spine']

    # 1. Missing default spines (chararts/<charId>.ab -> defaultskin.prefab)
    need_default = sorted({job['charId'] for job in jobs if job['isDefault'] and not job.get('spine') and job['charId'] not in default_spine_by_char})
    log(f'spine (default): extracting {len(need_default)} missing base models...')
    for cid in need_default:
        bundle = bundle_map.get(f'chararts/{cid.lower()}.ab')
        if bundle is None:
            continue
        try:
            env = UnityPy.load(str(bundle))
            container = {k.lower(): v for k, v in env.container.items()}
            want = f'/{cid.lower()}/defaultskin.prefab'
            ref = next((v for k, v in sorted(container.items()) if k.endswith(want)), None)
            if ref is None:
                continue
            sub = f'spine/{cid}/default'
            res = extract_front_spine(env, ref, sub, cid, out_dir, log, atlas_pages, pick_spine_node, prefab_spine_nodes, write_spine, _text_bytes)
            if res:
                entry, skel_path = res
                holder = {'entry': entry}
                default_spine_by_char[cid] = holder
                pending.append((holder, skel_path))
        except Exception as err:
            log(f'warn default spine {cid}: {err}')

    # 2. Missing @ outfit spines (skinpack/<charId>.ab)
    need_outfits = defaultdict(list)
    for job in jobs:
        if job['isDefault'] or job.get('spine'):
            continue
        mid = job.get('modelId')
        if mid and mid != DEFAULT_MODEL:
            need_outfits[job['charId']].append(job)

    log(f'spine (outfits): extracting {sum(len(v) for v in need_outfits.values())} missing outfit models across {len(need_outfits)} chars...')
    for cid in sorted(need_outfits):
        bundle = bundle_map.get(f'skinpack/{cid.lower()}.ab')
        if bundle is None:
            continue
        try:
            env = UnityPy.load(str(bundle))
            container = {k.lower(): v for k, v in env.container.items()}
        except Exception as err:
            log(f'warn skinpack {cid}: {err}')
            continue
        for job in need_outfits[cid]:
            mid = job['modelId'].lower()
            want = f'/{mid}.prefab'
            ref = next((v for k, v in sorted(container.items()) if 'battle/prefabs/skins/' in k and k.endswith(want)), None)
            if ref is None:
                continue
            try:
                sub = f'spine/{cid}/{safe_slug(job["skinId"])}'
                res = extract_front_spine(env, ref, sub, cid, out_dir, log, atlas_pages, pick_spine_node, prefab_spine_nodes, write_spine, _text_bytes)
                if res:
                    entry, skel_path = res
                    holder = {'entry': entry}
                    job['_spineHolder'] = holder
                    pending.append((holder, skel_path))
            except Exception as err:
                log(f'warn outfit spine {job["skinId"]}: {err}')

    if pending:
        log(f'parsing {len(pending)} extracted Spine skeletons with skin-models.mjs...')
        batch_size = 100
        for i in range(0, len(pending), batch_size):
            chunk = pending[i:i + batch_size]
            proc = subprocess.run([node, str(Path(__file__).with_name('skin-models.mjs'))],
                                  input=json.dumps([p[1] for p in chunk]), capture_output=True, check=True,
                                  text=True, encoding='utf-8', timeout=300)
            for (holder, skel), meta in zip(chunk, json.loads(proc.stdout), strict=True):
                if 'error' in meta:
                    log(f'warn {skel}: {meta["error"]}')
                    holder['entry'] = None
                else:
                    holder['entry'] = {**holder['entry'], **meta}

    for job in jobs:
        if job.get('spine'):
            continue
        holder = job.pop('_spineHolder', None)
        if holder and holder.get('entry'):
            job['spine'] = holder['entry']
            continue
        if job['isDefault'] or not job.get('modelId') or job.get('modelId') == DEFAULT_MODEL:
            base = default_spine_by_char.get(job['charId'])
            if isinstance(base, dict) and 'entry' in base:
                if base['entry']:
                    job['spine'] = base['entry']
            elif isinstance(base, dict):
                job['spine'] = base


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--client', type=Path, default=None, help='Windows Arknights directory containing Arknights_Data')
    ap.add_argument('--skin-table', type=Path, default=ROOT / '.cache' / 'gamedata' / 'excel' / 'skin_table.json')
    ap.add_argument('--char-table', type=Path, default=None)
    ap.add_argument('--patch-table', type=Path, default=None)
    ap.add_argument('--root', type=Path, default=ROOT)
    ap.add_argument('--node', default='node')
    ap.add_argument('--no-spine', action='store_true')
    args = ap.parse_args()

    root = args.root.resolve()
    client = args.client or detect_client()
    if client is None:
        ap.error('Arknights client directory not found; pass --client')
    ab_root = client / 'Arknights_Data' / 'StreamingAssets' / 'AB' / 'Windows'
    if not ab_root.is_dir():
        ap.error(f'AB Windows folder not found under {ab_root}')

    char_table_path = args.char_table or find_latest_char_table(root)
    if not char_table_path or not char_table_path.is_file():
        ap.error('character_table.json not found; pass --char-table')
    patch_table_path = args.patch_table or (char_table_path.parent / 'char_patch_table.json')

    skin_table = load_json(args.skin_table)
    char_table = load_json(char_table_path)
    patch_table = load_json(patch_table_path) if patch_table_path.is_file() else {}
    assets_path = root / 'data' / 'assets.json'
    assets_doc = load_json(assets_path) if assets_path.is_file() else {}
    local_skins_path = root / 'data' / 'local-skins.json'
    local_skins_doc = load_json(local_skins_path) if local_skins_path.is_file() else {}

    owners = build_owners(char_table, patch_table)
    jobs = build_jobs(skin_table, owners)
    seed_existing_assets(jobs, root, assets_doc, local_skins_doc)

    import aklz4  # noqa: F401
    import UnityPy

    out_dir = root / 'public' / 'assets' / 'local' / 'card-skins'
    out_dir.mkdir(parents=True, exist_ok=True)
    log = lambda line: print(line, flush=True)

    bundle_map = active_bundle_map(ab_root, log)
    extract_missing_sprites(bundle_map, jobs, out_dir, log, UnityPy)
    if not args.no_spine:
        extract_missing_spines(bundle_map, jobs, root, out_dir, args.node, log, UnityPy)

    jobs.sort(key=lambda j: (-j['rarity'], j['charId'], 1 if j['isDefault'] else 0, j['sortId'], j['skinId']))

    out_rows = []
    for j in jobs:
        if not j.get('avatar') and not j.get('portrait'):
            log(f'skip (no pictures) {j["skinId"]}')
            continue
        row = {
            'skinId': j['skinId'],
            'charId': j['charId'],
            'charName': j['charName'],
            'appellation': j['appellation'],
            'rarity': j['rarity'],
            'name': j['name'],
            'group': j['group'],
            'isDefault': j['isDefault'],
            'stage': j['stage'],
            'avatar': j.get('avatar'),
            'portrait': j.get('portrait'),
            'roomPortrait': j.get('roomPortrait'),
            'spine': j.get('spine'),
        }
        out_rows.append(row)

    out_file = root / 'data' / 'card-skins.json'
    tmp_file = root / 'data' / f'card-skins.json.tmp'
    doc = {'format': 1, 'skins': out_rows}
    tmp_file.write_text(
        '{"format":1,"skins":[\n' + ',\n'.join(json.dumps(r, ensure_ascii=False, separators=(',', ':')) for r in out_rows) + '\n]}\n',
        encoding='utf-8',
    )
    tmp_file.replace(out_file)

    alt_cnt = sum(1 for r in out_rows if not r['isDefault'])
    def_cnt = sum(1 for r in out_rows if r['isDefault'])
    sp_cnt = sum(1 for r in out_rows if r['spine'])
    char_cnt = len({r['charId'] for r in out_rows})
    log(f'wrote {out_file}: {len(out_rows)} skins ({alt_cnt} outfits + {def_cnt} defaults) across {char_cnt} operators, {sp_cnt} with front Spine')


if __name__ == '__main__':
    main()
