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
import math
from pathlib import Path
import re
import subprocess

import bundle_paths
from bundles import resource_index

ROOT = Path(__file__).resolve().parents[2]
URL_PREFIX = '/assets/local/card-skins/'
SAFE_PAGE = re.compile(r'[a-zA-Z0-9._-]+\.(?:png|webp)\Z')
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


def valid_dyn_illust_obj(root, di):
    if not isinstance(di, dict):
        return False
    if not public_file_exists(root, di.get('skel')) or not public_file_exists(root, di.get('atlas')):
        return False
    texs = di.get('textures')
    if not isinstance(texs, list) or not texs or not all(public_file_exists(root, t) for t in texs):
        return False
    if not isinstance(di.get('cameraSize'), (int, float)) or not isinstance(di.get('skelScale'), (int, float)):
        return False
    if not isinstance(di.get('localPos'), list) or len(di['localPos']) != 2:
        return False
    if not isinstance(di.get('adjust'), dict):
        return False
    if di.get('bg') is not None and not public_file_exists(root, di['bg']):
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
            'rawCharId': str(rec.get('charId') or owner),
            'charName': meta['charName'],
            'appellation': meta['appellation'],
            'rarity': meta['rarity'],
            'name': name,
            'group': group,
            'isDefault': is_default,
            'stage': stage,
            'avatarId': rec.get('avatarId') or None,
            'portraitId': rec.get('portraitId') or None,
            'illustId': rec.get('illustId') or None,
            'dynIllustId': rec.get('dynIllustId') or None,
            'modelId': None if is_default else ((rec.get('battleSkin') or {}).get('skinOrPrefabId') or None),
            'sortId': sort_id if isinstance(sort_id, (int, float)) else 1e9,
        })
    return jobs


def seed_existing_assets(jobs, root, assets_doc, local_skins_doc, card_skins_doc=None):
    """Populate avatar / portrait / roomPortrait / spine from existing files under public/ when valid."""
    base_chars = (assets_doc or {}).get('chars') or {}
    local_chars = (local_skins_doc or {}).get('chars') or {}
    prev_skins = {r.get('skinId'): r for r in ((card_skins_doc or {}).get('skins') or []) if isinstance(r, dict) and r.get('skinId')}

    for job in jobs:
        cid = job['charId']
        sid = job['skinId']
        prev = prev_skins.get(sid)
        if prev:
            if public_file_exists(root, prev.get('avatar')):
                job['avatar'] = prev['avatar']
            if public_file_exists(root, prev.get('portrait')):
                job['portrait'] = prev['portrait']
            if public_file_exists(root, prev.get('roomPortrait')):
                job['roomPortrait'] = prev['roomPortrait']
            if valid_spine_obj(root, prev.get('spine')):
                job['spine'] = prev['spine']
            if valid_dyn_illust_obj(root, prev.get('dynIllust')):
                job['dynIllust'] = prev['dynIllust']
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
            if not job.get('avatar') and public_file_exists(root, av):
                job['avatar'] = av
            if not job.get('portrait') and public_file_exists(root, po):
                job['portrait'] = po
            if not job.get('roomPortrait') and public_file_exists(root, rp):
                job['roomPortrait'] = rp
            sp = (bc.get('spine') or {}).get('front')
            if not job.get('spine') and valid_spine_obj(root, sp):
                job['spine'] = sp
        else:
            ls = ((local_chars.get(cid) or {}).get('skins') or {}).get(sid) or {}
            if not job.get('avatar') and public_file_exists(root, ls.get('avatar')):
                job['avatar'] = ls['avatar']
            if not job.get('portrait') and public_file_exists(root, ls.get('portrait')):
                job['portrait'] = ls['portrait']
            if not job.get('roomPortrait') and public_file_exists(root, ls.get('roomPortrait')):
                job['roomPortrait'] = ls['roomPortrait']
            sp = (ls.get('spine') or {}).get('front')
            if not job.get('spine') and valid_spine_obj(root, sp):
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


def _unpremultiply_rgba(im):
    from PIL import Image
    rgba = im.convert('RGBA')
    px = bytearray(rgba.tobytes())
    for i in range(0, len(px), 4):
        a = px[i + 3]
        if 0 < a < 255:
            half = a >> 1
            px[i] = min(255, (px[i] * 255 + half) // a)
            px[i + 1] = min(255, (px[i + 1] * 255 + half) // a)
            px[i + 2] = min(255, (px[i + 2] * 255 + half) // a)
    return Image.frombytes('RGBA', rgba.size, bytes(px))


def normalize_pages(out_dir, sub, group, atlas, atlas_pages, convert_webp=False, pma_pages=None):
    text = (out_dir / sub / atlas).read_text(encoding='utf-8')
    pages = atlas_pages(text)
    webp_supported = False
    if convert_webp:
        try:
            from PIL import Image, features
            webp_supported = bool(features.check('webp'))
        except Exception:
            webp_supported = False

    def page_is_pma(page_name):
        if isinstance(pma_pages, dict):
            if page_name in pma_pages:
                return bool(pma_pages[page_name])
            if len(pages) == 1 and len(pma_pages) == 1:
                return bool(next(iter(pma_pages.values())))
            return False
        if isinstance(pma_pages, (set, frozenset)):
            return page_name in pma_pages
        return bool(pma_pages)

    for i, page in enumerate(pages):
        is_pma = page_is_pma(page)
        new = page
        if convert_webp and webp_supported and page.lower().endswith('.png'):
            stem = page[:-4]
            cand = f'{stem}.webp'
            new = cand if SAFE_PAGE.fullmatch(cand) else f'page-{i}-{hashlib.sha256(page.encode()).hexdigest()[:8]}.webp'
            src_path = out_dir / sub / page
            dst_path = out_dir / sub / new
            if src_path.is_file():
                webp_opts = {'lossless': True, 'exact': True, 'method': 4} if is_pma else {'quality': 88, 'method': 5, 'exact': True}
                with Image.open(src_path) as im:
                    out_im = _unpremultiply_rgba(im) if is_pma else im
                    out_im.save(dst_path, 'WEBP', **webp_opts)
                src_path.unlink()
                group[new] = {**group.pop(page), 'path': f'{URL_PREFIX}{sub}/{new}'}
        elif not SAFE_PAGE.fullmatch(page):
            new = f'page-{i}-{hashlib.sha256(page.encode()).hexdigest()[:8]}.png'
            (out_dir / sub / page).replace(out_dir / sub / new)
            group[new] = {**group.pop(page), 'path': f'{URL_PREFIX}{sub}/{new}'}
        if new != page:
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


# Official Waiting Room Seat Card (`player_solt_item_room.prefab` in [uc]autochessouter) geometry:
#   group_char viewport: 232x458 centered at (0, 0), Masked
#   group_char/root (_illustContainer): pos=(0, -39), localScale=(0.725, 0.725)
ROOM_VP_W = 232.0
ROOM_VP_H = 458.0
ROOM_ROOT_X = 0.0
ROOM_ROOT_Y = -39.0
ROOM_ROOT_SCALE = 0.725
ROOM_DPR = 2.0
ROOM_OUT_W = int(round(ROOM_VP_W * ROOM_DPR))  # 464
ROOM_OUT_H = int(round(ROOM_VP_H * ROOM_DPR))  # 916
ROOM_WEBP = {'quality': 90, 'method': 4, 'alpha_quality': 100}


def _root_rect_transform(go_tt, objects):
    for c in go_tt.get('m_Component') or []:
        cid = (c.get('component') or {}).get('m_PathID')
        obj = objects.get(cid)
        if obj is not None and obj.type.name == 'RectTransform':
            return obj.read_typetree()
    return None


def render_room_portrait_from_prefab(prefab_ref, out_path, Image):
    """Render an operator illust prefab 1:1 into `player_solt_item_room/group_char` (464x916 RGBA WebP)."""
    from skins import illust_raster, prefab_image

    prefab_obj = prefab_ref.deref()
    objects = prefab_obj.assets_file.objects
    go_tt = prefab_obj.read_typetree()
    rt = _root_rect_transform(go_tt, objects)
    if rt is None:
        return False
    sprite_obj, alpha_obj = prefab_image(go_tt, objects)
    if sprite_obj is None:
        return False

    img = illust_raster(sprite_obj.read(), alpha_obj)
    if img.mode != 'RGBA':
        img = img.convert('RGBA')

    ap = rt['m_AnchoredPosition']
    sd = rt['m_SizeDelta']
    piv = rt['m_Pivot']
    sc = rt['m_LocalScale']

    gx = ROOM_ROOT_X + ROOM_ROOT_SCALE * float(ap['x'])
    gy = ROOM_ROOT_Y + ROOM_ROOT_SCALE * float(ap['y'])
    rw = ROOM_ROOT_SCALE * abs(float(sd['x']) * float(sc['x']))
    rh = ROOM_ROOT_SCALE * abs(float(sd['y']) * float(sc['y']))
    if rw <= 0 or rh <= 0:
        rw = ROOM_ROOT_SCALE * float(img.width)
        rh = ROOM_ROOT_SCALE * float(img.height)

    u_left = gx - float(piv['x']) * rw
    u_right = u_left + rw
    u_bottom = gy - float(piv['y']) * rh
    u_top = u_bottom + rh

    dst_x0 = (u_left + ROOM_VP_W * 0.5) * ROOM_DPR
    dst_x1 = (u_right + ROOM_VP_W * 0.5) * ROOM_DPR
    dst_y0 = (ROOM_VP_H * 0.5 - u_top) * ROOM_DPR
    dst_y1 = (ROOM_VP_H * 0.5 - u_bottom) * ROOM_DPR

    ix0 = max(0, int(math.ceil(dst_x0)))
    iy0 = max(0, int(math.ceil(dst_y0)))
    ix1 = min(ROOM_OUT_W, int(math.floor(dst_x1)))
    iy1 = min(ROOM_OUT_H, int(math.floor(dst_y1)))

    canvas = Image.new('RGBA', (ROOM_OUT_W, ROOM_OUT_H), (0, 0, 0, 0))
    if ix1 > ix0 and iy1 > iy0 and dst_x1 > dst_x0 and dst_y1 > dst_y0:
        scale_x = float(img.width) / (dst_x1 - dst_x0)
        scale_y = float(img.height) / (dst_y1 - dst_y0)
        sx0 = max(0.0, (ix0 - dst_x0) * scale_x)
        sy0 = max(0.0, (iy0 - dst_y0) * scale_y)
        sx1 = min(float(img.width), (ix1 - dst_x0) * scale_x)
        sy1 = min(float(img.height), (iy1 - dst_y0) * scale_y)
        patch = img.resize((ix1 - ix0, iy1 - iy0), Image.Resampling.LANCZOS, box=(sx0, sy0, sx1, sy1))
        canvas.paste(patch, (ix0, iy0))

    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = out_path.with_name(f'.tmp-{out_path.name}')
    canvas.save(tmp, 'WEBP', **ROOM_WEBP)
    tmp.replace(out_path)
    return True


def _find_illust_prefab(container, illust_id):
    want = '/' + illust_id.lower() + '.prefab'
    hit = next((v for k, v in sorted(container.items()) if k.endswith(want)), None)
    if hit is not None:
        return hit
    return next((v for k, v in sorted(container.items()) if k.endswith('/' + illust_id.lower() + 'b.prefab')), None)


def extract_room_portraits(bundle_map, jobs, out_dir, log, UnityPy, force=False):
    from PIL import Image

    by_bundle = defaultdict(list)
    ready = 0
    for job in jobs:
        rel_file = f'room/{safe_slug(job["skinId"])}.webp'
        target = out_dir / rel_file
        if not force and target.is_file():
            job['roomPortrait'] = URL_PREFIX + rel_file
            ready += 1
            continue
        iid = job.get('illustId')
        if not iid:
            continue
        cid = str(job['charId']).lower()
        rcid = str(job.get('rawCharId') or job['charId']).lower()
        if not job['isDefault']:
            keys = [f'skinpack/{cid}.ab', f'skinpack/{rcid}.ab', f'chararts/{cid}.ab', f'chararts/{rcid}.ab']
        else:
            keys = [f'chararts/{cid}.ab', f'chararts/{rcid}.ab', f'skinpack/{cid}.ab', f'skinpack/{rcid}.ab']
        cands = []
        for k in keys:
            bp = bundle_map.get(k)
            if bp is not None and bp not in cands:
                cands.append(bp)
        if not cands:
            continue
        by_bundle[cands[0]].append((job, rel_file, target, iid, cands[1:]))

    if not by_bundle:
        log(f'roomPortrait: all {ready} room illusts already extracted')
        return

    total_jobs = sum(len(v) for v in by_bundle.values())
    log(f'roomPortrait: rendering {total_jobs} official 1:1 room illusts across {len(by_bundle)} bundles ({ready} cached)...')
    ok_cnt = 0
    fallback_queue = defaultdict(list)

    for bpath, items in sorted(by_bundle.items(), key=lambda kv: str(kv[0])):
        try:
            env = UnityPy.load(str(bpath))
            container = {k.lower(): v for k, v in env.container.items() if k.lower().endswith('.prefab')}
        except Exception as err:
            log(f'warn room bundle {bpath.name}: {err}')
            continue
        for job, rel_file, target, iid, alt_bpaths in items:
            prefab_ref = _find_illust_prefab(container, iid)
            if prefab_ref is None:
                if alt_bpaths:
                    fallback_queue[alt_bpaths[0]].append((job, rel_file, target, iid, alt_bpaths[1:]))
                continue
            try:
                if render_room_portrait_from_prefab(prefab_ref, target, Image):
                    job['roomPortrait'] = URL_PREFIX + rel_file
                    ok_cnt += 1
            except Exception as err:
                log(f'warn room illust {job["skinId"]} ({iid}): {err}')

    while fallback_queue:
        batch = list(sorted(fallback_queue.items(), key=lambda kv: str(kv[0])))
        fallback_queue.clear()
        for bpath, items in batch:
            try:
                env = UnityPy.load(str(bpath))
                container = {k.lower(): v for k, v in env.container.items() if k.lower().endswith('.prefab')}
            except Exception as err:
                log(f'warn room fallback bundle {bpath.name}: {err}')
                continue
            for job, rel_file, target, iid, rest in items:
                prefab_ref = _find_illust_prefab(container, iid)
                if prefab_ref is None:
                    if rest:
                        fallback_queue[rest[0]].append((job, rel_file, target, iid, rest[1:]))
                    continue
                try:
                    if render_room_portrait_from_prefab(prefab_ref, target, Image):
                        job['roomPortrait'] = URL_PREFIX + rel_file
                        ok_cnt += 1
                except Exception as err:
                    log(f'warn room illust {job["skinId"]} ({iid}): {err}')

    log(f'roomPortrait: rendered {ok_cnt} room illusts ({ready + ok_cnt}/{len(jobs)} total)')


def _dyn_page_pma_map(objects, sda_tree):
    get = lambda pptr: objects.get(pptr['m_PathID']) if pptr and not pptr.get('m_FileID') else None  # noqa: E731
    pma_map = {}
    for aref in sda_tree.get('atlasAssets') or []:
        aa = get(aref)
        if aa is None:
            continue
        for mref in aa.read_typetree().get('materials') or []:
            mo = get(mref)
            if mo is None:
                continue
            mtt = mo.read_typetree()
            sp = mtt.get('m_SavedProperties') or {}
            floats = {k: float(v) for k, v in sp.get('m_Floats') or []}
            texs = dict(sp.get('m_TexEnvs') or [])
            main = get((texs.get('_MainTex') or {}).get('m_Texture'))
            if main is None:
                continue
            kw = set(mtt.get('m_ValidKeywords') or mtt.get('m_ShaderKeywords') or [])
            is_pma = (
                '_USEBLEED_ON' not in kw
                and floats.get('_UseBleed', 0.0) < 0.5
                and floats.get('_StraightAlphaInput', 0.0) < 0.5
            )
            pma_map[main.read().m_Name + '.png'] = is_pma
    return pma_map


_QUAD_VERTS = ((-0.5, -0.5, 0.0), (0.5, -0.5, 0.0), (0.5, 0.5, 0.0), (-0.5, 0.5, 0.0))
_QUAD_UVS = ((0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0))
_QUAD_TRIS = (((0, 0), (1, 1), (2, 2)), ((0, 0), (2, 2), (3, 3)))
_IDENTITY_MAT4 = [[1.0, 0.0, 0.0, 0.0], [0.0, 1.0, 0.0, 0.0], [0.0, 0.0, 1.0, 0.0], [0.0, 0.0, 0.0, 1.0]]


def _load_shader_map(ab_root):
    from extract import dep_bundles
    import UnityPy

    shader_map = {}
    if not ab_root:
        return shader_map
    for dep in dep_bundles(ab_root, {'Material'}):
        try:
            env = UnityPy.load(str(dep))
            for o in env.objects:
                if o.type.name == 'Shader':
                    s = o.read()
                    nm = getattr(getattr(s, 'm_ParsedForm', None), 'm_Name', None) or getattr(s, 'm_Name', None)
                    if nm:
                        shader_map[o.path_id] = nm
        except Exception:
            continue
    return shader_map


def _mat4_mul(A, B):
    return [[sum(A[i][k] * B[k][j] for k in range(4)) for j in range(4)] for i in range(4)]


def _trs_mat4(pos, rot, scale):
    x, y, z, w = rot
    xx, yy, zz = x * x, y * y, z * z
    xy, xz, yz = x * y, x * z, y * z
    wx, wy, wz = w * x, w * y, w * z
    sx, sy, sz = scale
    return [
        [(1.0 - 2.0 * (yy + zz)) * sx, 2.0 * (xy - wz) * sy, 2.0 * (xz + wy) * sz, pos[0]],
        [2.0 * (xy + wz) * sx, (1.0 - 2.0 * (xx + zz)) * sy, 2.0 * (yz - wx) * sz, pos[1]],
        [2.0 * (xz - wy) * sx, 2.0 * (yz + wx) * sy, (1.0 - 2.0 * (xx + yy)) * sz, pos[2]],
        [0.0, 0.0, 0.0, 1.0],
    ]


def _transform_pt(M, p):
    return (
        M[0][0] * p[0] + M[0][1] * p[1] + M[0][2] * p[2] + M[0][3],
        M[1][0] * p[0] + M[1][1] * p[1] + M[1][2] * p[2] + M[1][3],
        M[2][0] * p[0] + M[2][1] * p[1] + M[2][2] * p[2] + M[2][3],
    )


def _parse_unity_mesh(mesh_obj):
    obj_txt = mesh_obj.export()
    verts, uvs, tris = [], [], []
    for line in obj_txt.splitlines():
        if line.startswith('v '):
            p = line.split()
            verts.append((-float(p[1]), float(p[2]), float(p[3])))
        elif line.startswith('vt '):
            p = line.split()
            uvs.append((float(p[1]), float(p[2])))
        elif line.startswith('f '):
            pts = line.split()[1:]
            idx = []
            for tok in pts:
                parts = tok.split('/')
                vi = int(parts[0]) - 1
                ti = int(parts[1]) - 1 if len(parts) > 1 and parts[1] else vi
                idx.append((vi, ti))
            for k in range(1, len(idx) - 1):
                tris.append((idx[0], idx[k], idx[k + 1]))
    return verts, uvs, tris


def _prepare_wrapped_tex(im, u_min, u_max, v_min, v_max, wrap_u, wrap_v):
    from PIL import Image

    w, h = im.size
    iu0 = min(0, int(math.floor(u_min)))
    iu1 = max(1, int(math.ceil(u_max)))
    iy0 = min(0, int(math.floor(1.0 - v_max)))
    iy1 = max(1, int(math.ceil(1.0 - v_min)))
    nx = min(4, iu1 - iu0)
    ny = min(4, iy1 - iy0)
    if nx == 1 and ny == 1 and iu0 == 0 and iy0 == 0:
        return im, 0, 0
    out = Image.new('RGBA', (w * nx, h * ny), (0, 0, 0, 0))
    for ty in range(ny):
        gy = iy0 + ty
        for tx in range(nx):
            gx = iu0 + tx
            if gx == 0 and gy == 0:
                tile = im
            else:
                tile = im
                if wrap_u == 1 and gx != 0:
                    col = im.crop((0, 0, 1, h)) if gx < 0 else im.crop((w - 1, 0, w, h))
                    tile = col.resize((w, h), Image.Resampling.NEAREST)
                if wrap_v == 1 and gy != 0:
                    row = tile.crop((0, 0, w, 1)) if gy < 0 else tile.crop((0, h - 1, w, h))
                    tile = row.resize((w, h), Image.Resampling.NEAREST)
            out.paste(tile, (tx * w, ty * h))
    return out, -iu0 * w, -iy0 * h


def _solve_affine_2d(src_tri, dst_tri):
    (x0, y0), (x1, y1), (x2, y2) = dst_tri
    (u0, v0), (u1, v1), (u2, v2) = src_tri
    det = x0 * (y1 - y2) + x1 * (y2 - y0) + x2 * (y0 - y1)
    if abs(det) < 1e-6:
        return None
    inv = 1.0 / det
    a = (u0 * (y1 - y2) + u1 * (y2 - y0) + u2 * (y0 - y1)) * inv
    b = (u0 * (x2 - x1) + u1 * (x0 - x2) + u2 * (x1 - x0)) * inv
    c = (u0 * (x1 * y2 - x2 * y1) + u1 * (x2 * y0 - x0 * y2) + u2 * (x0 * y1 - x1 * y0)) * inv
    d = (v0 * (y1 - y2) + v1 * (y2 - y0) + v2 * (y0 - y1)) * inv
    e = (v0 * (x2 - x1) + v1 * (x0 - x2) + v2 * (x1 - x0)) * inv
    f = (v0 * (x1 * y2 - x2 * y1) + v1 * (x2 * y0 - x0 * y2) + v2 * (x0 * y1 - x1 * y0)) * inv
    return (a, b, c, d, e, f)


def _render_tri_onto(canvas, tex_rgba, src_tri_px, dst_tri_px, Image, ImageDraw, ImageChops):
    W, H = canvas.size
    xs = (dst_tri_px[0][0], dst_tri_px[1][0], dst_tri_px[2][0])
    ys = (dst_tri_px[0][1], dst_tri_px[1][1], dst_tri_px[2][1])
    x0 = max(0, int(math.floor(min(xs))))
    y0 = max(0, int(math.floor(min(ys))))
    x1 = min(W, int(math.ceil(max(xs))) + 1)
    y1 = min(H, int(math.ceil(max(ys))) + 1)
    if x1 <= x0 or y1 <= y0:
        return
    local_dst = [(p[0] - x0, p[1] - y0) for p in dst_tri_px]
    aff = _solve_affine_2d(src_tri_px, local_dst)
    if aff is None:
        return
    bw, bh = x1 - x0, y1 - y0
    warped = tex_rgba.transform((bw, bh), Image.Transform.AFFINE, aff, resample=Image.Resampling.BILINEAR)
    mask = Image.new('L', (bw, bh), 0)
    ImageDraw.Draw(mask).polygon(local_dst, fill=255)
    warped.putalpha(ImageChops.multiply(warped.getchannel('A'), mask))
    canvas.paste(Image.alpha_composite(canvas.crop((x0, y0, x1, y1)), warped), (x0, y0))


def _render_dyn_bg(go_obj, objects, shader_map, camera_size, adj, out_path):
    from PIL import Image, ImageChops, ImageDraw

    unit_x = ROOM_ROOT_SCALE * float(adj['w']) / (2.0 * float(camera_size))
    unit_y = ROOM_ROOT_SCALE * float(adj['h']) / (2.0 * float(camera_size))
    ax = float(adj['x'])
    ay = float(adj['y'])

    def world_to_px(wx, wy):
        ui_x = ROOM_ROOT_SCALE * ax + wx * unit_x
        ui_y = ROOM_ROOT_Y + ROOM_ROOT_SCALE * ay + wy * unit_y
        return ((ROOM_VP_W * 0.5 + ui_x) * ROOM_DPR, (ROOM_VP_H * 0.5 - ui_y) * ROOM_DPR)

    draws = []

    def walk(cur_go, parent_M, depth=0):
        tt = cur_go.read_typetree()
        name = tt.get('m_Name') or ''
        if not tt.get('m_IsActive', 1):
            return
        if depth > 0 and any(k in name.lower() for k in ('special', 'interact', 'touch', 'start')):
            return
        children = []
        mf = mr = None
        local_M = _IDENTITY_MAT4
        for c in tt.get('m_Component') or []:
            co = objects.get((c.get('component') or {}).get('m_PathID'))
            if co is None:
                continue
            t = co.type.name
            if t in ('Transform', 'RectTransform'):
                tr = co.read_typetree()
                p = tr.get('m_LocalPosition') or {}
                r = tr.get('m_LocalRotation') or {}
                s = tr.get('m_LocalScale') or {}
                local_M = _trs_mat4(
                    (float(p.get('x', 0.0)), float(p.get('y', 0.0)), float(p.get('z', 0.0))),
                    (float(r.get('x', 0.0)), float(r.get('y', 0.0)), float(r.get('z', 0.0)), float(r.get('w', 1.0))),
                    (float(s.get('x', 1.0)), float(s.get('y', 1.0)), float(s.get('z', 1.0))),
                )
                for ch in tr.get('m_Children') or []:
                    cho = objects.get(ch.get('m_PathID'))
                    if cho is not None:
                        gid = (cho.read_typetree().get('m_GameObject') or {}).get('m_PathID')
                        if gid in objects:
                            children.append(objects[gid])
            elif t == 'MeshFilter':
                mf = co.read_typetree()
            elif t == 'MeshRenderer':
                mr = co.read_typetree()
        W_M = _mat4_mul(parent_M, local_M)
        if depth > 0 and mr and mr.get('m_Enabled', 1) and int(mr.get('m_SortingOrder') or 0) < 0:
            so = int(mr.get('m_SortingOrder') or 0)
            mref = (mf or {}).get('m_Mesh') or {}
            mats = mr.get('m_Materials') or []
            mo = objects.get(mats[0].get('m_PathID')) if mats and not mats[0].get('m_FileID') else None
            if mo is not None:
                mtt = mo.read_typetree()
                sh_pid = (mtt.get('m_Shader') or {}).get('m_PathID')
                sh = shader_map.get(sh_pid) or ''
                sp = mtt.get('m_SavedProperties') or {}
                fl = {fk: float(fv) for fk, fv in sp.get('m_Floats') or []}
                texs = dict(sp.get('m_TexEnvs') or [])
                mt_env = texs.get('_MainTex') or {}
                mt_ref = mt_env.get('m_Texture') or {}
                has_dis = bool((texs.get('_DissolveTex') or {}).get('m_Texture', {}).get('m_PathID'))
                has_ram = bool((texs.get('_RamTex') or {}).get('m_Texture', {}).get('m_PathID'))
                is_add = (fl.get('_DstBlend') == 1.0) or ('Add' in sh)
                is_bad_sh = ('Spine' in sh) or ('GrabPass' in sh) or ('Dissolve' in sh)
                is_heavy_custom = ('CustomData' in sh) and (fl.get('_DisturbInfluenceMainUV', 0.0) >= 0.2) and ('bg' not in name.lower())
                if (not is_add and not is_bad_sh and not has_dis and not has_ram and not is_heavy_custom
                        and not mt_ref.get('m_FileID') and mt_ref.get('m_PathID') in objects):
                    draws.append((so, len(draws), W_M, mref, objects[mt_ref['m_PathID']], mt_env))
        for ch in children:
            walk(ch, W_M, depth + 1)

    walk(go_obj, _IDENTITY_MAT4, 0)
    if not draws:
        return False
    draws.sort(key=lambda item: (item[0], item[1]))

    canvas = Image.new('RGBA', (ROOM_OUT_W, ROOM_OUT_H), (0, 0, 0, 0))
    drawn = 0
    for _, _, W_M, mref, tex_obj, mt_env in draws:
        if mref.get('m_PathID') == 10210:
            verts, uvs, tris = _QUAD_VERTS, _QUAD_UVS, _QUAD_TRIS
        elif not mref.get('m_FileID') and mref.get('m_PathID') in objects:
            verts, uvs, tris = _parse_unity_mesh(objects[mref['m_PathID']].read())
        else:
            continue
        if not verts or not uvs or not tris:
            continue
        to = tex_obj.read()
        im = to.image.convert('RGBA')
        tw, th = im.size
        wrap_u = getattr(to.m_TextureSettings, 'm_WrapU', 0)
        wrap_v = getattr(to.m_TextureSettings, 'm_WrapV', 0)
        uv_sc = mt_env.get('m_Scale') or {'x': 1.0, 'y': 1.0}
        uv_off = mt_env.get('m_Offset') or {'x': 0.0, 'y': 0.0}
        sx, sy = float(uv_sc.get('x', 1.0)), float(uv_sc.get('y', 1.0))
        ox, oy = float(uv_off.get('x', 0.0)), float(uv_off.get('y', 0.0))
        t_uvs = [(u * sx + ox, v * sy + oy) for (u, v) in uvs]
        w_im, dx, dy = _prepare_wrapped_tex(
            im,
            min(u for u, _ in t_uvs),
            max(u for u, _ in t_uvs),
            min(v for _, v in t_uvs),
            max(v for _, v in t_uvs),
            wrap_u,
            wrap_v,
        )
        for (v0, t0), (v1, t1), (v2, t2) in tris:
            if max(v0, v1, v2) >= len(verts) or max(t0, t1, t2) >= len(t_uvs):
                continue
            p0 = world_to_px(*_transform_pt(W_M, verts[v0])[:2])
            p1 = world_to_px(*_transform_pt(W_M, verts[v1])[:2])
            p2 = world_to_px(*_transform_pt(W_M, verts[v2])[:2])
            s0 = (t_uvs[t0][0] * tw + dx, (1.0 - t_uvs[t0][1]) * th + dy)
            s1 = (t_uvs[t1][0] * tw + dx, (1.0 - t_uvs[t1][1]) * th + dy)
            s2 = (t_uvs[t2][0] * tw + dx, (1.0 - t_uvs[t2][1]) * th + dy)
            _render_tri_onto(canvas, w_im, (s0, s1, s2), (p0, p1, p2), Image, ImageDraw, ImageChops)
        drawn += 1

    if not drawn:
        return False
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = out_path.with_name(f'.tmp-{out_path.name}')
    canvas.save(tmp, 'WEBP', **ROOM_WEBP)
    tmp.replace(out_path)
    return True


def _dyn_illust_from_prefab(prefab_ref, sub, char_id, out_dir, log, atlas_pages, write_spine, safe_name, _text_bytes, shader_map=None):
    prefab_obj = prefab_ref.deref()
    objects = prefab_obj.assets_file.objects
    go_tt = prefab_obj.read_typetree()

    local_pos = [0.0, 0.0]
    local_scale = [1.0, 1.0]
    camera_size = 10.0
    adjust = {'x': 0.0, 'y': 0.0, 'w': 2048.0, 'h': 2048.0}
    extra_tracks = []
    sda_tree = None

    for c in go_tt.get('m_Component') or []:
        co = objects.get((c.get('component') or {}).get('m_PathID'))
        if co is None:
            continue
        try:
            tt = co.read_typetree()
        except Exception:
            continue
        if co.type.name == 'Transform':
            lp = tt.get('m_LocalPosition') or {}
            ls = tt.get('m_LocalScale') or {}
            local_pos = [round(float(lp.get('x', 0.0)), 4), round(float(lp.get('y', 0.0)), 4)]
            local_scale = [round(float(ls.get('x', 1.0)), 4), round(float(ls.get('y', 1.0)), 4)]
        elif co.type.name == 'MonoBehaviour':
            if '_cameraSize' in tt:
                camera_size = round(float(tt.get('_cameraSize') or 10.0), 4)
                adj0 = (tt.get('_adjustes') or [{}])[0]
                off = adj0.get('offset') or {}
                sz = adj0.get('size') or {}
                adjust = {
                    'x': round(float(off.get('x', 0.0)), 4),
                    'y': round(float(off.get('y', 0.0)), 4),
                    'w': round(float(sz.get('x', 2048.0)), 4),
                    'h': round(float(sz.get('y', 2048.0)), 4),
                }
                for item in tt.get('_extraTrackAnimations') or []:
                    if isinstance(item, dict):
                        t_idx = item.get('trackIndex')
                        a_name = item.get('animationName')
                        if isinstance(t_idx, int) and t_idx >= 1 and isinstance(a_name, str) and a_name.strip():
                            extra_tracks.append({'track': t_idx, 'anim': a_name.strip()})
            elif 'skeletonDataAsset' in tt:
                sref = tt['skeletonDataAsset']
                sda_obj = objects.get(sref['m_PathID']) if sref and not sref.get('m_FileID') else None
                if sda_obj is not None:
                    sda_tree = sda_obj.read_typetree()

    if sda_tree is None:
        return None
    skel_scale = round(float(sda_tree.get('scale') or 0.01), 6)

    for ar in sda_tree.get('atlasAssets') or []:
        aa = objects.get(ar['m_PathID']) if not ar.get('m_FileID') else None
        af = aa.read_typetree().get('atlasFile') if aa else None
        a = objects.get(af['m_PathID']) if af and not af.get('m_FileID') else None
        if a:
            if any(not re.fullmatch(r'[a-zA-Z0-9_# .\[\]-]+\.png', n) or n.startswith('.')
                   for n in atlas_pages(_text_bytes(a.read()).decode('utf-8', 'replace'))):
                raise ValueError('unexpected dyn atlas page file name')

    dest_dir = out_dir / sub
    if dest_dir.is_dir():
        for old in dest_dir.iterdir():
            if old.is_file():
                old.unlink()

    group = {}
    # Keep raw page names (e.g. `#`) intact so multi-page atlases match before `normalize_pages` renames them.
    rename = lambda kind, official: safe_name(official) if kind == 'skel' else official  # noqa: E731
    write_spine(objects, sda_tree, sub, char_id, out_dir, group, log, rename=rename)
    if sub not in group:
        return None
    files = group[sub]
    for val in files.values():
        if isinstance(val, dict) and isinstance(val.get('path'), str):
            rel = val['path'].removeprefix('/assets/local/')
            val['path'] = URL_PREFIX + rel
    skel = next((k for k in files if k.endswith('.skel')), None)
    if not skel:
        return None
    atlas = skel[:-5] + '.atlas'

    skel_path = out_dir / sub / skel
    if skel_path.is_file() and skel_path.read_bytes().lstrip(b'\xef\xbb\xbf \t\r\n').startswith(b'{'):
        json_name = skel[:-5] + '.json'
        skel_path.replace(out_dir / sub / json_name)
        files[json_name] = {**files.pop(skel), 'path': f'{URL_PREFIX}{sub}/{json_name}'}
        skel = json_name

    pma_map = _dyn_page_pma_map(objects, sda_tree)
    pages = normalize_pages(out_dir, sub, files, atlas, atlas_pages, convert_webp=True, pma_pages=pma_map)
    entry = {
        'skel': files[skel]['path'],
        'atlas': files[atlas]['path'],
        'textures': pages,
        'cameraSize': camera_size,
        'skelScale': skel_scale,
        'localPos': local_pos,
        'localScale': local_scale,
        'adjust': adjust,
    }
    if extra_tracks:
        entry['extraTracks'] = extra_tracks
    if _render_dyn_bg(prefab_obj, objects, shader_map or {}, camera_size, adjust, out_dir / sub / 'bg.webp'):
        entry['bg'] = f'{URL_PREFIX}{sub}/bg.webp'
    return entry


def extract_dyn_illusts(bundle_map, jobs, root, out_dir, log, UnityPy, ab_root=None, force=False, force_bg=False):
    from extract import _text_bytes, atlas_pages, safe_name, write_spine

    todo = []
    bg_todo = []
    cached = 0
    for job in jobs:
        did = job.get('dynIllustId')
        if not did:
            continue
        stem = str(did).removeprefix('dyn_illust_').lower()
        bpath = bundle_map.get(f'arts/dynchars/{stem}.ab')
        if not force and valid_dyn_illust_obj(root, job.get('dynIllust')):
            cached += 1
            if bpath is not None and (force_bg or 'bg' not in job['dynIllust']):
                bg_todo.append((job, did, bpath))
            continue
        if bpath is None:
            continue
        todo.append((job, did, bpath))

    if not todo and not bg_todo:
        log(f'dynIllust: all {cached} dynamic illusts already extracted')
        return

    shader_map = _load_shader_map(ab_root)

    if todo:
        log(f'dynIllust: extracting {len(todo)} official dynamic illust Spines ({cached} cached)...')
        ok_cnt = 0
        for job, did, bpath in todo:
            try:
                env = UnityPy.load(str(bpath))
                prefabs = [v for k, v in sorted(env.container.items()) if k.lower().endswith('.prefab')]
                if not prefabs:
                    continue
                want = '/' + did.lower() + '.prefab'
                ref = next((v for k, v in sorted(env.container.items()) if k.lower().endswith(want)), prefabs[0])
                sub = f'dyn/{safe_slug(job["skinId"])}'
                entry = _dyn_illust_from_prefab(
                    ref, sub, job['charId'], out_dir, log, atlas_pages, write_spine, safe_name, _text_bytes, shader_map=shader_map
                )
                if entry:
                    job['dynIllust'] = entry
                    ok_cnt += 1
            except Exception as err:
                log(f'warn dynIllust {job["skinId"]} ({did}): {err}')
        log(f'dynIllust: extracted {ok_cnt} dynamic illusts ({cached + ok_cnt} ready)')

    if bg_todo:
        log(f'dynIllust bg: rendering character-free backgrounds for {len(bg_todo)} dynamic illusts...')
        bg_ok = 0
        for job, did, bpath in bg_todo:
            try:
                env = UnityPy.load(str(bpath))
                prefabs = [v for k, v in sorted(env.container.items()) if k.lower().endswith('.prefab')]
                if not prefabs:
                    continue
                want = '/' + did.lower() + '.prefab'
                ref = next((v for k, v in sorted(env.container.items()) if k.lower().endswith(want)), prefabs[0])
                prefab_obj = ref.deref()
                objs = prefab_obj.assets_file.objects
                di = dict(job['dynIllust'])
                sub = f'dyn/{safe_slug(job["skinId"])}'
                bg_file = out_dir / sub / 'bg.webp'
                if _render_dyn_bg(prefab_obj, objs, shader_map, di['cameraSize'], di['adjust'], bg_file):
                    di['bg'] = f'{URL_PREFIX}{sub}/bg.webp'
                    bg_ok += 1
                else:
                    di.pop('bg', None)
                    if bg_file.is_file():
                        bg_file.unlink()
                job['dynIllust'] = di
            except Exception as err:
                log(f'warn dynIllust bg {job["skinId"]} ({did}): {err}')
        log(f'dynIllust bg: rendered {bg_ok}/{len(bg_todo)} character-free backgrounds')


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--client', type=Path, default=None, help='Windows Arknights directory containing Arknights_Data')
    ap.add_argument('--skin-table', type=Path, default=ROOT / '.cache' / 'gamedata' / 'excel' / 'skin_table.json')
    ap.add_argument('--char-table', type=Path, default=None)
    ap.add_argument('--patch-table', type=Path, default=None)
    ap.add_argument('--root', type=Path, default=ROOT)
    ap.add_argument('--node', default='node')
    ap.add_argument('--no-spine', action='store_true')
    ap.add_argument('--force-room-illust', action='store_true')
    ap.add_argument('--skip-room-illust', action='store_true')
    ap.add_argument('--force-dyn-illust', action='store_true')
    ap.add_argument('--force-dyn-bg', action='store_true')
    ap.add_argument('--skip-dyn-illust', action='store_true')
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
    prev_card_skins_path = root / 'data' / 'card-skins.json'
    prev_card_skins_doc = load_json(prev_card_skins_path) if prev_card_skins_path.is_file() else {}

    owners = build_owners(char_table, patch_table)
    jobs = build_jobs(skin_table, owners)
    seed_existing_assets(jobs, root, assets_doc, local_skins_doc, prev_card_skins_doc)

    import aklz4  # noqa: F401
    import UnityPy

    out_dir = root / 'public' / 'assets' / 'local' / 'card-skins'
    out_dir.mkdir(parents=True, exist_ok=True)
    log = lambda line: print(line, flush=True)

    bundle_map = active_bundle_map(ab_root, log)
    extract_missing_sprites(bundle_map, jobs, out_dir, log, UnityPy)
    if not args.skip_room_illust:
        extract_room_portraits(bundle_map, jobs, out_dir, log, UnityPy, force=args.force_room_illust)
    if not args.skip_dyn_illust:
        extract_dyn_illusts(
            bundle_map, jobs, root, out_dir, log, UnityPy,
            ab_root=ab_root, force=args.force_dyn_illust, force_bg=args.force_dyn_bg,
        )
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
            'dynIllust': j.get('dynIllust'),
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
