"""Extract all official Arknights player avatars and namecard skins into `data/player-profile.json` and
`public/assets/local/profile/`.

Sources:
  - Local Arknights client bundles (`spritepack/ui_player_avatar_list_*.ab`, `arts/ui/namecardskin/[uc]nc_*.ab`)
  - Official metadata `excel/display_meta_table.json` (`playerAvatarData`, `nameCardV2Data`)
"""
import argparse
import fnmatch
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tempfile
import urllib.request

from autochess_themes import _sprite_raster
from card_skins import active_bundle_map, detect_client, load_json

ROOT = Path(__file__).resolve().parents[2]
URL_PREFIX = '/assets/local/profile/'
DISPLAY_META_URL = 'https://raw.githubusercontent.com/Kengxxiao/ArknightsGameData/master/zh_CN/gamedata/excel/display_meta_table.json'
AVATAR_WEBP = {'quality': 92, 'method': 4, 'alpha_quality': 100}
NAMECARD_WEBP = {'quality': 90, 'method': 4, 'alpha_quality': 100}
DYN_AVATAR_WEBP = {'quality': 84, 'method': 4}
DYN_NAMECARD_WEBP = {'quality': 82, 'method': 4}

AVATAR_TYPE_FALLBACK = {
    'ASSISTANT': ('名片形象', 1),
    'DYNAMIC': ('动态头像', 2),
    'SPECIAL': ('特殊获取', 3),
    'ACTIVITY': ('活动头像', 4),
    'DEFAULT': ('默认头像', 5),
}
NAMECARD_GROUP_FALLBACK = {
    'DYNAMIC': ('动态名片', 1),
    'SPECIAL': ('高阶名片', 2),
    'BASE': ('基础名片', 3),
}


def safe_slug(text):
    digest = hashlib.sha256(str(text).encode('utf-8')).hexdigest()[:8]
    stem = re.sub(r'[^A-Za-z0-9._-]+', '-', str(text)).strip('._-').lower()[:48] or 'item'
    return f'{stem}-{digest}'


def save_webp(img, path, opts):
    if img.mode != 'RGBA':
        img = img.convert('RGBA')
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f'.tmp-{path.name}')
    img.save(tmp, 'WEBP', **opts)
    tmp.replace(path)


def save_animated_webp(frames, durations_ms, path, opts):
    rgba = [f.convert('RGBA') if f.mode != 'RGBA' else f for f in frames]
    if not rgba:
        raise ValueError('no frames to save')
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f'.tmp-{path.name}')
    if len(rgba) == 1:
        rgba[0].save(tmp, 'WEBP', **opts)
    else:
        rgba[0].save(
            tmp,
            'WEBP',
            save_all=True,
            append_images=rgba[1:],
            duration=durations_ms,
            loop=0,
            minimize_size=False,
            **opts,
        )
    tmp.replace(path)


def is_animated_webp(path):
    if not path.is_file():
        return False
    from PIL import Image
    try:
        with Image.open(path) as im:
            return bool(getattr(im, 'is_animated', False)) and int(getattr(im, 'n_frames', 1)) > 1
    except Exception:
        return False


def rgba_hex(col):
    if not isinstance(col, dict):
        return None
    try:
        r = max(0, min(255, int(round(float(col.get('r', 0)) * 255))))
        g = max(0, min(255, int(round(float(col.get('g', 0)) * 255))))
        b = max(0, min(255, int(round(float(col.get('b', 0)) * 255))))
        return f'#{r:02x}{g:02x}{b:02x}'
    except (TypeError, ValueError):
        return None


def find_display_meta(root, explicit=None, offline=False, log=print):
    if explicit and explicit.is_file():
        return explicit
    matches = sorted((root / '.cache').glob('gamedata*/excel/display_meta_table.json'),
                     key=lambda p: p.stat().st_mtime, reverse=True)
    if matches:
        return matches[0]
    if offline:
        return None
    target = root / '.cache' / 'gamedata' / 'excel' / 'display_meta_table.json'
    target.parent.mkdir(parents=True, exist_ok=True)
    log(f'downloading display_meta_table.json from {DISPLAY_META_URL}...')
    req = urllib.request.Request(DISPLAY_META_URL, headers={'User-Agent': 'Stronghold-Protocol/extract'})
    with urllib.request.urlopen(req, timeout=60) as resp:
        raw = resp.read().decode('utf-8')
    json.loads(raw)
    tmp = target.with_name('.tmp-display_meta_table.json')
    tmp.write_text(raw, encoding='utf-8')
    tmp.replace(target)
    return target


def infer_avatar_type(aid):
    low = aid.lower()
    if low == 'avatar_ass_01':
        return 'ASSISTANT'
    if low.startswith('avatar_def_'):
        return 'DEFAULT'
    if low.startswith('avatar_dyn_'):
        return 'DYNAMIC'
    if low.startswith('avatar_activity_'):
        return 'ACTIVITY'
    return 'SPECIAL'


def extract_avatars(bmap, meta, out_dir, log, UnityPy, force=False):
    pa = (meta or {}).get('playerAvatarData') or {}
    type_data = pa.get('avatarTypeData') or {}
    avatar_list = pa.get('avatarList') or []

    # 1. Extract all sprites from spritepack/ui_player_avatar_list_*.ab
    sprite_urls = {}
    bundles = [p for k, p in sorted(bmap.items()) if fnmatch.fnmatch(k, 'spritepack/ui_player_avatar_list_*.ab')]
    log(f'avatars: scanning {len(bundles)} avatar spritepacks...')
    extracted = 0
    cached = 0
    for bpath in bundles:
        try:
            env = UnityPy.load(str(bpath))
        except Exception as err:
            log(f'warn avatar bundle {bpath.name}: {err}')
            continue
        for obj in env.objects:
            if obj.type.name != 'Sprite':
                continue
            try:
                sp = obj.read()
                name = str(sp.m_Name or '').strip()
                if not name:
                    continue
                rel = f'avatars/{safe_slug(name)}.webp'
                dst = out_dir / rel
                if force or not dst.is_file():
                    img = _sprite_raster(sp)
                    if img is None:
                        continue
                    save_webp(img, dst, AVATAR_WEBP)
                    extracted += 1
                else:
                    cached += 1
                sprite_urls[name.lower()] = (name, URL_PREFIX + rel)
            except Exception as err:
                log(f'warn avatar sprite in {bpath.name}: {err}')

    log(f'avatars: {len(sprite_urls)} sprites ready ({extracted} extracted, {cached} cached)')

    # 2. Build ordered types
    avatar_types = []
    seen_types = set()
    for tid, tinfo in sorted(type_data.items(), key=lambda kv: (kv[1].get('sortId', 99), kv[0])):
        seen_types.add(tid)
        avatar_types.append({
            'id': tid,
            'name': str(tinfo.get('typeName') or AVATAR_TYPE_FALLBACK.get(tid, (tid, 99))[0]),
            'sortId': int(tinfo.get('sortId', 99)),
        })
    for tid, (tname, tsort) in sorted(AVATAR_TYPE_FALLBACK.items(), key=lambda kv: kv[1][1]):
        if tid not in seen_types:
            avatar_types.append({'id': tid, 'name': tname, 'sortId': tsort})

    type_sort_map = {t['id']: t['sortId'] for t in avatar_types}

    # 3. Merge official metadata + any new sprites not yet in display_meta_table
    rows = []
    seen_ids = set()
    for rec in avatar_list:
        if not isinstance(rec, dict):
            continue
        aid = str(rec.get('avatarId') or '').strip()
        if not aid:
            continue
        atype = str(rec.get('avatarType') or infer_avatar_type(aid))
        sort_id = int(rec.get('avatarIdSort') or 9999)
        if aid == 'avatar_ass_01' or atype == 'ASSISTANT':
            seen_ids.add(aid.lower())
            rows.append({
                'id': aid,
                'type': 'ASSISTANT',
                'name': str(rec.get('avatarItemName') or '名片形象'),
                'desc': str(rec.get('avatarDesc') or '跟随当前名片形象'),
                'sortId': sort_id,
                'dynamic': False,
                'assistant': True,
                'art': None,
            })
            continue
        sp_entry = sprite_urls.get(aid.lower())
        if sp_entry is None:
            continue
        seen_ids.add(aid.lower())
        canonical_id, art_url = sp_entry
        raw_name = str(rec.get('avatarItemName') or '').strip()
        if not raw_name or raw_name == '\\':
            raw_name = canonical_id
        raw_desc = str(rec.get('avatarDesc') or '').replace('\\n', ' ').strip()
        rows.append({
            'id': canonical_id,
            'type': atype,
            'name': raw_name,
            'desc': raw_desc,
            'sortId': sort_id,
            'dynamic': atype == 'DYNAMIC' or bool(rec.get('dynAvatarId')),
            'assistant': False,
            'art': art_url,
        })

    if 'avatar_ass_01' not in seen_ids:
        seen_ids.add('avatar_ass_01')
        rows.append({
            'id': 'avatar_ass_01',
            'type': 'ASSISTANT',
            'name': '当前名片形象',
            'desc': '跟随当前名片形象',
            'sortId': 0,
            'dynamic': False,
            'assistant': True,
            'art': None,
        })

    for low_id, (canonical_id, art_url) in sorted(sprite_urls.items()):
        if low_id in seen_ids:
            continue
        seen_ids.add(low_id)
        atype = infer_avatar_type(canonical_id)
        rows.append({
            'id': canonical_id,
            'type': atype,
            'name': canonical_id,
            'desc': '',
            'sortId': 9000,
            'dynamic': atype == 'DYNAMIC',
            'assistant': False,
            'art': art_url,
        })

    rows.sort(key=lambda r: (type_sort_map.get(r['type'], 99), r['sortId'], r['id']))
    return avatar_types, rows


def _extract_namecard_bundle(bpath, UnityPy, Image):
    env = UnityPy.load(str(bpath))
    objs = {o.path_id: o for o in env.objects}
    skin_id = None
    theme_color = None
    text_color = None
    tmpl_groups = []

    for obj in env.objects:
        if obj.type.name != 'MonoBehaviour':
            continue
        try:
            tt = obj.read_typetree()
        except Exception:
            continue
        sid = tt.get('_skinId')
        if isinstance(sid, str) and sid.strip():
            skin_id = sid.strip()
            theme_color = rgba_hex(tt.get('_themeColor'))
            text_color = rgba_hex(tt.get('_themeTextColor'))
            for idx, g in enumerate(tt.get('_skinTmplSpriteGroups') or []):
                if not isinstance(g, dict):
                    continue
                so = objs.get((g.get('shortBg') or {}).get('m_PathID'))
                lo = objs.get((g.get('longBg') or {}).get('m_PathID'))
                if so is not None or lo is not None:
                    tmpl_groups.append((idx, so, lo))
            break

    if not skin_id:
        # Handle fallback bundles like [uc]nc_dragonboat_1.<hash>.ab that carry direct sprites without skin_style MB
        m = re.match(r'^(?:\[uc\])?(nc_[A-Za-z0-9_]+?)(?:\.[0-9a-f]+)?\.ab$', bpath.name, re.I)
        if not m:
            return None
        sprites = {}
        for obj in env.objects:
            if obj.type.name == 'Sprite':
                sp = obj.read()
                sprites[str(sp.m_Name or '').lower()] = obj
        so = sprites.get('short') or sprites.get('name_card_short')
        lo = sprites.get('long') or sprites.get('name_card_long')
        if so is None and lo is None:
            return None
        skin_id = m.group(1)
        tmpl_groups.append((0, so, lo))

    if not tmpl_groups:
        return None

    return {
        'skinId': skin_id,
        'themeColor': theme_color,
        'textColor': text_color,
        'groups': tmpl_groups,
    }


def extract_namecards(bmap, meta, out_dir, log, UnityPy, force=False):
    from PIL import Image

    nc_meta = (meta or {}).get('nameCardV2Data') or {}
    skin_data = nc_meta.get('skinData') or {}
    group_datas = nc_meta.get('skinGroupDatas') or []

    # Sort map from skinGroupDatas
    group_sort = {}
    namecard_groups = []
    seen_groups = set()
    for gd in sorted(group_datas, key=lambda x: int(x.get('sortId', 99))):
        gtype = str(gd.get('type') or '')
        if not gtype:
            continue
        seen_groups.add(gtype)
        namecard_groups.append({
            'id': gtype,
            'name': str(gd.get('title') or NAMECARD_GROUP_FALLBACK.get(gtype, (gtype, 99))[0]),
            'sortId': int(gd.get('sortId', 99)),
        })
        for idx, item in enumerate(gd.get('items') or []):
            if isinstance(item, dict) and item.get('id'):
                group_sort[item['id']] = (int(gd.get('sortId', 99)), int(item.get('sortId', idx)))

    for gtype, (gname, gsort) in sorted(NAMECARD_GROUP_FALLBACK.items(), key=lambda kv: kv[1][1]):
        if gtype not in seen_groups:
            namecard_groups.append({'id': gtype, 'name': gname, 'sortId': gsort})

    nc_bundles = sorted(
        [(k, p) for k, p in bmap.items()
         if k.startswith('arts/ui/namecardskin/') and '[uc]nc_' in k and '/spine/' not in k],
        key=lambda kv: kv[0],
    )
    log(f'namecards: scanning {len(nc_bundles)} namecard skin bundles...')
    rows = []
    seen_skins = set()
    extracted = 0
    cached = 0

    for k, bpath in nc_bundles:
        try:
            parsed = _extract_namecard_bundle(bpath, UnityPy, Image)
        except Exception as err:
            log(f'warn namecard {bpath.name}: {err}')
            continue
        if not parsed:
            continue
        sid = parsed['skinId']
        if sid in seen_skins:
            continue
        seen_skins.add(sid)

        multi = len(parsed['groups']) > 1
        variants = []
        for idx, so, lo in parsed['groups']:
            vid = sid if idx == 0 else f'{sid}#{idx}'
            suffix = f'_v{idx}' if multi else ''
            short_url = None
            long_url = None
            for kind, obj in (('short', so), ('long', lo)):
                if obj is None:
                    continue
                rel = f'namecards/{safe_slug(sid)}{suffix}_{"s" if kind == "short" else "l"}.webp'
                dst = out_dir / rel
                if force or not dst.is_file():
                    img = _sprite_raster(obj.read())
                    if img is None:
                        continue
                    save_webp(img, dst, NAMECARD_WEBP)
                    extracted += 1
                else:
                    cached += 1
                if kind == 'short':
                    short_url = URL_PREFIX + rel
                else:
                    long_url = URL_PREFIX + rel
            if short_url or long_url:
                variants.append({'id': vid, 'tmpl': idx, 'short': short_url, 'long': long_url})

        if not variants:
            continue

        info = skin_data.get(sid) or {}
        gtype = str(info.get('type') or ('SPECIAL' if multi else 'BASE'))
        if gtype == 'UNKNOWN':
            gtype = 'BASE'
        gs = group_sort.get(sid, (NAMECARD_GROUP_FALLBACK.get(gtype, ('', 9))[1], int(info.get('sortId') or 999)))
        rows.append({
            'id': sid,
            'name': str(info.get('name') or sid),
            'groupType': gtype,
            'themeName': str(info.get('themeName') or ''),
            'desc': str(info.get('skinDesc') or '').replace('\\n', ' ').strip(),
            'sortId': gs[1],
            'groupOrder': gs[0],
            'dynamic': gtype == 'DYNAMIC',
            'themeColor': parsed['themeColor'] or '#0098dc',
            'textColor': parsed['textColor'] or '#ffffff',
            'variants': variants,
        })

    rows.sort(key=lambda r: (r['groupOrder'], r['sortId'], r['id']))
    for r in rows:
        r.pop('groupOrder', None)
    log(f'namecards: {len(rows)} skins ready ({sum(len(r["variants"]) for r in rows)} variants; {extracted} images extracted, {cached} cached)')
    return namecard_groups, rows


def _eval_curve(pts, t):
    if not pts:
        return 0.0
    if t <= pts[0][0]:
        return pts[0][1]
    for i in range(1, len(pts)):
        t0, v0 = pts[i - 1]
        t1, v1 = pts[i]
        if t <= t1:
            span = t1 - t0
            return v0 if span <= 1e-6 else v0 + (v1 - v0) * ((t - t0) / span)
    return pts[-1][1]


def _parse_frame_clip_timeline(clip_tt):
    curves = {}
    max_t = 0.0
    for fc in clip_tt.get('m_FloatCurves') or []:
        path = str(fc.get('path') or '').strip()
        pts = [(float(k['time']), float(k['value'])) for k in (fc.get('curve') or {}).get('m_Curve') or []]
        if path and pts:
            curves[path] = pts
            max_t = max(max_t, pts[-1][0])
    mc_stop = float((clip_tt.get('m_MuscleClip') or {}).get('m_StopTime') or 0.0)
    total_t = max(max_t, mc_stop)
    rate = float(clip_tt.get('m_SampleRate') or 60.0)
    steps = max(1, int(round(total_t * rate)))
    dt = total_t / steps
    timeline = []
    for s in range(steps):
        t = (s + 0.5) * dt
        best_path = max(curves.keys(), key=lambda p: _eval_curve(curves[p], t))
        dur_ms = int(round(dt * 1000))
        if timeline and timeline[-1][0] == best_path:
            timeline[-1] = (best_path, timeline[-1][1] + dur_ms)
        else:
            timeline.append((best_path, dur_ms))
    return timeline


def _textasset_bytes(obj):
    raw = obj.m_Script
    if isinstance(raw, str):
        return raw.encode('utf-8', 'surrogateescape')
    return bytes(raw)


def _run_headless_baker(jobs, work_dir, webp_opts, log):
    if not jobs:
        return 0
    from PIL import Image

    jobs_file = work_dir / 'jobs.json'
    jobs_file.write_text(json.dumps({'workDir': str(work_dir), 'jobs': jobs}, ensure_ascii=False), encoding='utf-8')
    script = Path(__file__).resolve().with_name('bake_dyn_profile.mjs')
    proc = subprocess.run(
        ['node', str(script), '--jobs', str(jobs_file)],
        capture_output=True,
        text=True,
        encoding='utf-8',
        check=False,
    )
    if proc.stderr:
        for line in proc.stderr.strip().splitlines():
            log(f'  baker: {line}')
    if proc.returncode != 0:
        raise RuntimeError(f'bake_dyn_profile.mjs failed (exit {proc.returncode}): {proc.stdout}\n{proc.stderr}')

    payload = json.loads(proc.stdout.strip().splitlines()[-1])
    written = 0
    for item in payload.get('results') or []:
        target = Path(item['targetPath'])
        frames = [Image.open(fp).convert('RGBA') for fp in item['framePaths']]
        durations = [int(item['durationMs'])] * len(frames)
        save_animated_webp(frames, durations, target, webp_opts)
        for f in frames:
            f.close()
        written += 1
    return written


SPINE_AVATAR_SPECS = {
    'avatar_dyn_01': {
        'skel': 'assets_avatar_dyn_01',
        'anim': 'loop',
        'duration': 12.0,
        'fps': 15,
        'fx': None,
    },
    'avatar_dyn_02': {
        'skel': 'assets_avatar_dyn_02',
        'anim': 'loop',
        'duration': 5.0,
        'fps': 18,
        'fx': {'kind': 'confetti', 'tex': 'color_paper_uip_sheet', 'tilesX': 2, 'tilesY': 2, 'count': 24, 'cycles': 3, 'seed': 202},
    },
    'avatar_dyn_03': {
        'skel': 'assets_avatar_dyn_03',
        'anim': 'loop',
        'duration': 5.3333,
        'fps': 18,
        'fx': {'kind': 'warm_motes', 'count': 12, 'cycles': 1, 'seed': 303},
    },
    'avatar_dyn_04': {
        'skel': 'assets_avatar_dyn_04',
        'anim': 'loop',
        'duration': 3.3333,
        'fps': 20,
        'fx': {'kind': 'dots', 'count': 16, 'cycles': 1, 'seed': 404},
    },
    'avatar_dyn_07': {
        'skel': 'assets_avatar_dyn_07',
        'anim': 'loop',
        'duration': 10.0,
        'fps': 15,
        'fx': {'kind': 'glass_shards', 'tex': 'imf_fx_add', 'count': 8, 'cycles': 2, 'seed': 707},
    },
    'avatar_dyn_08': {
        'skel': 'assets_spine_avatar_dyn_08',
        'anim': 'loop',
        'duration': 4.0,
        'fps': 20,
        'fx': {'kind': 'fragments', 'tex': 'fragment_sheet', 'tilesX': 2, 'tilesY': 2, 'count': 10, 'cycles': 1, 'seed': 808},
    },
}


def extract_dynamic_avatars(bmap, avatars, out_dir, log, UnityPy, force=False):
    from PIL import Image

    bundle_key = next((k for k in bmap if k.startswith('arts/dynavatars_') and k.endswith('.ab')), None)
    if not bundle_key:
        log('warn: arts/dynavatars_*.ab bundle missing; dynamic avatars remain static')
        return 0

    dyn_targets = {}
    for row in avatars:
        aid = row.get('id')
        art = row.get('art')
        if row.get('dynamic') and aid and art and art.startswith(URL_PREFIX):
            dst = out_dir / art[len(URL_PREFIX):]
            if force or not is_animated_webp(dst):
                dyn_targets[aid] = dst

    if not dyn_targets:
        log('dynavatars: all dynamic avatars already animated (cached)')
        return 0

    env = UnityPy.load(str(bmap[bundle_key]))
    tex2d = {}
    texts = {}
    clips = {}
    for obj in env.objects:
        if obj.type.name == 'Texture2D':
            d = obj.read()
            tex2d[str(d.m_Name)] = d.image
        elif obj.type.name == 'TextAsset':
            d = obj.read()
            texts[str(d.m_Name)] = _textasset_bytes(d)
        elif obj.type.name == 'AnimationClip':
            d = obj.read_typetree()
            clips[str(d.get('m_Name') or '')] = d

    upgraded = 0
    seq_prefixes = {'avatar_dyn_05': 'dog_sequence_', 'avatar_dyn_06': 'cat_sequence_'}
    for aid, prefix in seq_prefixes.items():
        if aid not in dyn_targets or aid not in clips:
            continue
        timeline = _parse_frame_clip_timeline(clips[aid])
        frames, durs = [], []
        for fkey, dms in timeline:
            im = tex2d.get(prefix + fkey)
            if im is None:
                continue
            frames.append(im.convert('RGBA').resize((150, 150), Image.Resampling.LANCZOS))
            durs.append(max(16, int(dms)))
        if frames:
            save_animated_webp(frames, durs, dyn_targets[aid], DYN_AVATAR_WEBP)
            upgraded += 1
            log(f'dynavatars: baked frame-sequence {aid} ({len(frames)} frames, {sum(durs)}ms loop)')

    spine_ids = [aid for aid in SPINE_AVATAR_SPECS if aid in dyn_targets]
    if spine_ids:
        with tempfile.TemporaryDirectory(prefix='sp_dynav_') as td:
            work_dir = Path(td)
            for name, im in tex2d.items():
                im.convert('RGBA').save(work_dir / f'{name}.png')
            jobs = []
            for aid in spine_ids:
                spec = SPINE_AVATAR_SPECS[aid]
                skel_name = spec['skel']
                raw_json = texts.get(skel_name)
                raw_atlas = texts.get(f'{skel_name}.atlas')
                if not raw_json or not raw_atlas:
                    log(f'warn: missing Spine files for {aid} ({skel_name})')
                    continue
                (work_dir / f'{skel_name}.json').write_bytes(raw_json)
                (work_dir / f'{skel_name}.atlas').write_bytes(raw_atlas)
                fx = None
                if spec['fx']:
                    fx = dict(spec['fx'])
                    tex_name = fx.pop('tex', None)
                    if tex_name and (work_dir / f'{tex_name}.png').is_file():
                        fx['texUrl'] = f'/work/{tex_name}.png'
                jobs.append({
                    'kind': 'spine_avatar',
                    'id': aid,
                    'jsonUrl': f'/work/{skel_name}.json',
                    'atlasUrl': f'/work/{skel_name}.atlas',
                    'animName': spec['anim'],
                    'duration': spec['duration'],
                    'fps': spec['fps'],
                    'outW': 150,
                    'outH': 150,
                    'fx': fx,
                    'outDir': str(work_dir / f'frames_{aid}'),
                    'targetPath': str(dyn_targets[aid]),
                })
            upgraded += _run_headless_baker(jobs, work_dir, DYN_AVATAR_WEBP, log)

    return upgraded


# Effect parameters from dyn/arts/ui/namecardskin/[uc]nc_p3r_1/effects/nc_p3r_1_{short,long}.prefab
NC_P3R_EFFECTS = {
    'short': {
        'frameCount': 75,
        'duration': 5.0,
        'streaks': [
            {'x': -263.9, 'y': 45.2, 'w': 166.1, 'h': 318.5, 'flipX': False, 'darkAlpha': 0.55, 'addAlpha': 0.34},
        ],
        'emitters': [
            {'x': -108.0, 'y': 1.8, 'boxW': 390.0, 'boxH': 188.0, 'count': 26, 'vyMin': 5.0, 'vyMax': 15.0, 'szMin': 56.0, 'szMax': 96.0, 'darkAlpha': 0.42, 'addAlpha': 0.9},
            {'x': 312.6, 'y': 8.4, 'boxW': 92.0, 'boxH': 206.0, 'count': 8, 'vyMin': 5.0, 'vyMax': 15.0, 'szMin': 56.0, 'szMax': 96.0, 'darkAlpha': 0.35, 'addAlpha': 0.65},
        ],
        'glows': [
            {'x': -262.0, 'y': -33.0, 'r': 220.0, 'rgb': '170,225,255', 'alpha': 0.24, 'phase': 0.0},
            {'x': -140.0, 'y': 10.0, 'r': 180.0, 'rgb': '210,242,255', 'alpha': 0.16, 'phase': 0.38},
        ],
    },
    'long': {
        'frameCount': 60,
        'duration': 5.0,
        'streaks': [
            {'x': 218.3, 'y': -19.0, 'w': 124.0, 'h': 246.3, 'flipX': False, 'darkAlpha': 0.48, 'addAlpha': 0.32},
            {'x': 410.6, 'y': 49.4, 'w': 124.0, 'h': 246.3, 'flipX': True, 'darkAlpha': 0.48, 'addAlpha': 0.32},
            {'x': -343.8, 'y': -38.4, 'w': 124.0, 'h': 246.3, 'flipX': True, 'darkAlpha': 0.48, 'addAlpha': 0.32},
        ],
        'emitters': [
            {'x': -327.6, 'y': 9.9, 'boxW': 280.0, 'boxH': 140.0, 'count': 22, 'vyMin': 4.5, 'vyMax': 13.0, 'szMin': 48.0, 'szMax': 82.0, 'darkAlpha': 0.4, 'addAlpha': 0.85},
            {'x': 223.0, 'y': 9.9, 'boxW': 320.0, 'boxH': 140.0, 'count': 32, 'vyMin': 4.5, 'vyMax': 13.0, 'szMin': 48.0, 'szMax': 82.0, 'darkAlpha': 0.4, 'addAlpha': 0.85},
        ],
        'glows': [
            {'x': -429.0, 'y': -26.0, 'r': 240.0, 'rgb': '170,225,255', 'alpha': 0.22, 'phase': 0.0},
            {'x': 0.0, 'y': 0.0, 'r': 210.0, 'rgb': '210,242,255', 'alpha': 0.16, 'phase': 0.45},
        ],
    },
}


def extract_dynamic_namecards(bmap, namecards, out_dir, log, UnityPy, force=False):
    from PIL import Image

    nc_p3r = next((n for n in namecards if n.get('id') == 'nc_p3r_1'), None)
    bkey = next((k for k in bmap if k.startswith('arts/ui/namecardskin/[uc]nc_p3r_1.') and k.endswith('.ab')), None)
    if not nc_p3r or not bkey:
        return 0

    targets = []
    for v in nc_p3r.get('variants') or []:
        idx = int(v.get('tmpl') or 0)
        for kind in ('short', 'long'):
            url = v.get(kind)
            if not url or not url.startswith(URL_PREFIX):
                continue
            dst = out_dir / url[len(URL_PREFIX):]
            if force or not is_animated_webp(dst):
                targets.append((idx, kind, dst))

    if not targets:
        log('namecards: dynamic nc_p3r_1 already animated (cached)')
        return 0

    env = UnityPy.load(str(bmap[bkey]))
    parsed = _extract_namecard_bundle(bmap[bkey], UnityPy, Image)
    by_tmpl = {idx: (so, lo) for idx, so, lo in (parsed or {}).get('groups') or []}
    tex2d = {}
    for obj in env.objects:
        if obj.type.name == 'Texture2D':
            d = obj.read()
            tex2d[str(d.m_Name)] = d.image

    if 'weather_raindrop' not in tex2d or 'weather_raindots_deep' not in tex2d:
        log('warn: missing nc_p3r_1 effect textures')
        return 0

    with tempfile.TemporaryDirectory(prefix='sp_dynnc_') as td:
        work_dir = Path(td)
        tex2d['weather_raindrop'].convert('RGBA').save(work_dir / 'weather_raindrop.png')
        tex2d['weather_raindots_deep'].convert('RGBA').save(work_dir / 'weather_raindots_deep.png')
        jobs = []
        for idx, kind, dst in targets:
            so, lo = by_tmpl.get(idx, (None, None))
            sp_obj = so if kind == 'short' else lo
            if sp_obj is None:
                continue
            base_im = _sprite_raster(sp_obj.read())
            if base_im is None:
                continue
            base_name = f'base_v{idx}_{kind}.png'
            base_im.convert('RGBA').save(work_dir / base_name)
            spec = NC_P3R_EFFECTS[kind]
            jobs.append({
                'kind': 'namecard',
                'id': f'nc_p3r_1_v{idx}_{kind}',
                'baseUrl': f'/work/{base_name}',
                'raindropUrl': '/work/weather_raindrop.png',
                'raindotsUrl': '/work/weather_raindots_deep.png',
                'frameCount': spec['frameCount'],
                'duration': spec['duration'],
                'seed': 5400 + idx * 31 + (0 if kind == 'short' else 7),
                'streaks': spec['streaks'],
                'emitters': spec['emitters'],
                'glows': spec['glows'],
                'outDir': str(work_dir / f'nc_v{idx}_{kind}'),
                'targetPath': str(dst),
            })
        return _run_headless_baker(jobs, work_dir, DYN_NAMECARD_WEBP, log)


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--client', type=Path, default=None, help='Windows Arknights directory containing Arknights_Data')
    ap.add_argument('--display-meta', type=Path, default=None)
    ap.add_argument('--root', type=Path, default=ROOT)
    ap.add_argument('--offline', action='store_true')
    ap.add_argument('--force', action='store_true')
    args = ap.parse_args()

    root = args.root.resolve()
    client = args.client or detect_client()
    if client is None:
        ap.error('Arknights client directory not found; pass --client')
    ab_root = client / 'Arknights_Data' / 'StreamingAssets' / 'AB' / 'Windows'
    if not ab_root.is_dir():
        ap.error(f'AB Windows folder not found under {ab_root}')

    log = lambda line: print(line, flush=True)
    meta_path = find_display_meta(root, args.display_meta, offline=args.offline, log=log)
    meta = load_json(meta_path) if meta_path and meta_path.is_file() else {}
    if not meta:
        log('warn: display_meta_table.json unavailable; falling back to bundle ids')

    import aklz4  # noqa: F401
    import UnityPy

    out_dir = root / 'public' / 'assets' / 'local' / 'profile'
    out_dir.mkdir(parents=True, exist_ok=True)
    bmap = active_bundle_map(ab_root, log)

    avatar_types, avatars = extract_avatars(bmap, meta, out_dir, log, UnityPy, force=args.force)
    namecard_groups, namecards = extract_namecards(bmap, meta, out_dir, log, UnityPy, force=args.force)

    dyn_av = extract_dynamic_avatars(bmap, avatars, out_dir, log, UnityPy, force=args.force)
    dyn_nc = extract_dynamic_namecards(bmap, namecards, out_dir, log, UnityPy, force=args.force)
    if dyn_av or dyn_nc:
        log(f'dynamic animations ready: {dyn_av} avatars, {dyn_nc} namecard variants baked')

    doc = {
        'version': 1,
        'source': 'Arknights AB spritepack/ui_player_avatar_list + arts/ui/namecardskin × display_meta_table',
        'avatarTypes': avatar_types,
        'avatars': avatars,
        'namecardGroups': namecard_groups,
        'namecards': namecards,
    }
    out_file = root / 'data' / 'player-profile.json'
    tmp_file = root / 'data' / 'player-profile.json.tmp'
    lines = [
        '{"version":1,"source":' + json.dumps(doc['source'], ensure_ascii=False) + ',',
        ' "avatarTypes":' + json.dumps(avatar_types, ensure_ascii=False, separators=(',', ':')) + ',',
        ' "avatars":[\n' + ',\n'.join('  ' + json.dumps(a, ensure_ascii=False, separators=(',', ':')) for a in avatars) + '\n ],',
        ' "namecardGroups":' + json.dumps(namecard_groups, ensure_ascii=False, separators=(',', ':')) + ',',
        ' "namecards":[\n' + ',\n'.join('  ' + json.dumps(n, ensure_ascii=False, separators=(',', ':')) for n in namecards) + '\n ]}\n',
    ]
    tmp_file.write_text('\n'.join(lines), encoding='utf-8')
    tmp_file.replace(out_file)
    log(f'wrote {out_file}: {len(avatars)} avatars across {len(avatar_types)} categories, {len(namecards)} namecards')


if __name__ == '__main__':
    main()
