// 选择自编 — CUSTOM_CHECK, after the strategy draft on a season that has diyBringLimits (规程: 0–2 per tier).
// 1:1 replication of official `auto_chess_diy_choose_state`, `auto_chess_diy_choose_player_card_item`,
// `auto_chess_diy_choose_level_view`, and `auto_chess_diy_choose_char_view`.
// Cards whose core is banned, or whose every add-on is banned, are grey and cannot be selected (the server's
// diyBanned list). Confirming none is 不带入自选. The screen opens with the timeout default checked.

import { useEffect, useState } from '../../vendor/hooks.module.js';
import { html, Button, Icon, TierChip, Tooltip, doctorNo } from '../ui/components.js';
import { useGameData, OperatorImage, BandIcon, PromotionIcon, PlayerAvatar, Img } from '../ui/gameComponents.js';
import { StepHeader, ExitModal } from '../ui/matchChrome.js';
import { MatchInfoDialog, matchInfoModel, MatchBondDialog } from '../ui/matchInfo.js';
import { actions } from '../ui/gameActions.js';
import { sortedPlayers, phaseTotalSeconds, pregameStepCount, pregameStepIndex } from '../ui/gameLogic.js';
import { useStore } from '../store.js';
import { data, useData, localAsset } from '../data.js';
import { subProfIconUrl, bondIconUrl } from '../ui/assetUrls.js';
import { PLAYER_PROFILE } from '../../../shared/playerProfile.js';
import { NAMECARD_KEY, profileStore, resolvePlayerNamecard } from '../ui/playerProfile.js';
import { pickChoices, slotRecord } from '../ui/diyModel.js';
import { cardKit } from './diyDeck.js';
import { SkillIcon, ModuleGlyph, PotMark } from './loadoutSections.js';
import { loadoutStore } from '../ui/loadoutSync.js';
import { defaultDiyBring, diyBringCap } from '../../../shared/diyBring.js';
import { diySlot, diySlotIds, isPrototypePick } from '../../../shared/diy.js';
import { t } from '../../../shared/i18n.js';

const cx = (...p) => p.flat().filter(Boolean).join(' ');
const ROMAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI'];

const bundle = () => ({ chess: data.get('chess'), backups: data.get('backups') });
const outerUrl = (name) => localAsset('ui/outer', name);

/**
 * Why a grey card cannot be brought: every bond of it is greyed (server gamedata bondsExclude, §37.200) — its core
 * bond(s) when it has no add-on, its add-ons when it has no core, else all of them.
 */
function greyReason(rec) {
  const bonds = Array.isArray(rec?.bonds) ? rec.bonds : [];
  const table = data.get('bonds') || {};
  const core = bonds.filter((b) => table[b]?.isCore).length;
  if (!core) return t('附加盟约均已禁用');
  return core === bonds.length ? t('核心盟约已禁用') : t('所属盟约均已禁用');
}

/** Official player card row (`auto_chess_diy_choose_player_card_item`). */
function DiyPlayerCard({ p, myId, picks, namecard, gd }) {
  const self = p.playerId === myId;
  const ready = Array.isArray(picks?.[p.playerId]);
  const band = p.bandId ? (gd?.band ? gd.band(p.bandId) : data.lookup('bands', p.bandId)) : null;
  const [badNc, setBadNc] = useState(false);
  const ncSrc = !badNc && namecard?.short ? namecard.short : null;
  const selfFrame = outerUrl('player_card_self_frame');
  const teamFrame = outerUrl('player_card_team_frame');
  const arrowArt = outerUrl('team_list_selected_arrow');
  const readyArt = outerUrl('player_card_ready');
  const bandTip = band ? `${band.name}\n${band.desc || ''}` : '';

  return html`<div class=${cx('diy-pcard', self && 'is-self', ready && 'is-ready')}>
    <div class=${cx('diy-pcard__body', ncSrc && 'has-nc')}>
      ${ncSrc ? html`<img key=${ncSrc} class="diy-pcard__nc" src=${ncSrc} alt="" aria-hidden="true" draggable=${false}
        onError=${() => setBadNc(true)} />` : null}
      <span class="diy-pcard__matte" aria-hidden="true"></span>
      <span class="diy-pcard__av"><${PlayerAvatar} player=${p} self=${self} /></span>
      <div class="diy-pcard__meta">
        <b class="diy-pcard__name">
          <span class="diy-pcard__nick">${p.name || t('博士')}</span>
          ${self ? html`<span class="diy-pcard__me">${t('你')}</span>` : null}
          ${p.isBot ? html`<span class="diy-pcard__ai">AI</span>` : null}
        </b>
        <span class="diy-pcard__sub">
          ${!p.isBot && p.playerId != null ? html`<span class="num">#${doctorNo(p.playerId)}</span>` : null}
          ${band ? html`<span class="diy-pcard__bname">${band.name}</span>` : null}
        </span>
      </div>
    </div>
    <div class="diy-pcard__cond">
      ${band ? html`<${Tooltip} text=${bandTip} placement="right">
        <div class="diy-pcard__bandbox" style=${teamFrame ? `--pf-tframe:url("${teamFrame}")` : null}>
          <${BandIcon} bandId=${p.bandId} size="md" />
        </div>
      <//>` : html`<div class="diy-pcard__bandbox is-empty" style=${teamFrame ? `--pf-tframe:url("${teamFrame}")` : null}>
        <span>—</span>
      </div>`}
      ${ready ? html`<span class="diy-pcard__done" title=${t('已确认')}
        style=${readyArt ? `--pf-done:url("${readyArt}")` : null}>${readyArt ? null : html`<${Icon} name="check" />`}</span>` : null}
    </div>
    ${self ? html`<span class="diy-pcard__sel" style=${selfFrame ? `--pf-self:url("${selfFrame}")` : null} aria-hidden="true">
      ${arrowArt ? html`<img class="diy-pcard__arrow" src=${arrowArt} alt="" draggable=${false} />` : html`<i class="diy-pcard__arrow-css"></i>`}
    </span>` : null}
  </div>`;
}

/** Official card (`auto_chess_diy_choose_char_view` + `auto_chess_deploy_char_item_view`). */
function DiyChooseCard({ slotId, tier, pick, pack, ops, on, grey, canEdit, onToggle }) {
  const m = data.get('assets');
  const rec = slotRecord(slotId, pick, pack);
  const unit = pack.backups?.units?.[pick.charId] || null;
  const proto = isPrototypePick(pack, tier, pick.charId);
  const ch = pickChoices(pick.charId, slotId, pack);
  const kit = ch ? cardKit(ch, pick) : { skill: pick.skillIndex ?? null, module: pick.uniEquipId ?? null };
  const sk = ch ? ch.skills.find((s) => s.index === kit.skill) || null : null;
  const skRec = sk ? sk.elite || sk.normal : null;
  const modRec = ch && kit.module ? ch.modules.find((x) => x.uniEquipId === kit.module)?.rec ?? null : null;
  const stars = Math.max(1, Math.min(6, Number(unit?.rarity) || 6));
  const bonds = Array.isArray(rec?.bonds) ? rec.bonds : [];
  const name = rec?.name || unit?.name || pick.charId;
  const normalLv = ch?.normal?.status?.level ?? null;
  const eliteLv = ch?.elite?.status?.level ?? null;
  const potVal = !proto ? ops?.[pick.charId]?.potential : null;
  const banArt = outerUrl('ban');
  const protoArt = outerUrl('operator_rhodes');

  return html`<button type="button"
      class=${cx('diy-card', `diy-card--t${tier}`, on && 'is-on', grey && 'is-banned', proto && 'is-proto')}
      data-testid="diy-check-card" data-slot=${slotId} disabled=${!canEdit || grey} aria-pressed=${on ? 'true' : 'false'}
      title=${grey ? greyReason(rec) : name} onClick=${onToggle}>
    <div class="diy-card__rail">
      <${TierChip} tier=${tier} size="sm" class="diy-card__tier" />
      ${ch ? html`<span class="diy-card__lv">
        <span class="diy-card__lvrow"><${PromotionIcon} m=${m} phase=${ch.normal?.status?.phase} class="diy-card__phase" /><b class="num">${normalLv ?? '—'}</b></span>
        <span class="diy-card__lvrow is-elite"><${PromotionIcon} m=${m} phase=${ch.elite?.status?.phase} class="diy-card__phase" /><b class="num">${eliteLv ?? '—'}</b></span>
      </span>` : html`<span class="diy-card__noinfo">NO INFO</span>`}
      ${Number.isFinite(potVal) && potVal > 0 ? html`<${PotMark} cv=${{ potential: potVal }} />` : null}
    </div>
    <div class="diy-card__art">
      <${OperatorImage} m=${m} chess=${{ charId: pick.charId, assets: unit?.assets }} portrait avatarFallback
        fallback=${html`<span class="diy-card__glyph">${[...name][0] || '?'}</span>`} />
      <${Img} src=${subProfIconUrl(m, unit)} class="diy-card__sub" />
      ${proto ? html`<span class="diy-card__proto" title=${t('原型')}>
        <${Img} src=${protoArt} fallback=${html`<${Icon} name="rook" />`} />
      </span>` : null}
      <span class="diy-card__kit">
        <span class="diy-card__kslot"><${SkillIcon} m=${m} rec=${skRec} index=${kit.skill} size="q" /></span>
        <span class="diy-card__kslot"><${ModuleGlyph} m=${m} rec=${modRec} id=${kit.module ?? 'none'} size="q" /></span>
      </span>
    </div>
    <div class="diy-card__meta">
      <span class="diy-card__stars" aria-hidden="true">${'★'.repeat(stars)}</span>
      <span class="diy-card__name">${name}</span>
      <span class="diy-card__bonds">${bonds.map((b) => html`<span key=${b} class="diy-card__bond" title=${data.lookup('bonds', b)?.name || b}>
        <${Img} src=${bondIconUrl(m, b)} fallback=${html`<i></i>`} />
      </span>`)}</span>
    </div>
    ${on && !grey ? html`<span class="diy-card__check" aria-hidden="true"><${Icon} name="check" /></span>` : null}
    ${grey ? html`<span class="diy-card__ban">
      ${banArt ? html`<img src=${banArt} alt="" aria-hidden="true" draggable=${false} />` : html`<${Icon} name="close" />`}
      <small>${greyReason(rec)}</small>
    </span>` : null}
  </button>`;
}

/** 选择自编 screen. */
export function DiyCheckScreen() {
  const pub = useStore((s) => s.match.public);
  const priv = useStore((s) => s.match.private);
  const myId = useStore((s) => s.me.playerId);
  const roomSeats = useStore((s) => s.room?.seats);
  const solo = useStore((s) => s.room?.mode === 'solo') || String(pub?.modeId || '').includes('single');
  const gd = useGameData();
  useData('local', PLAYER_PROFILE);
  const rawProfile = data.getRaw(PLAYER_PROFILE);
  const myNamecard = useStore((s) => s[NAMECARD_KEY], Object.is, profileStore);
  const ops = useStore((s) => s.ops, Object.is, loadoutStore);
  const [exit, setExit] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [bondId, setBondId] = useState(null);
  const [busy, setBusy] = useState(false);
  // null = the player has not touched the list, so the shown selection is the server's timeout default.
  const [picked, setPicked] = useState(null);
  useEffect(() => { setBondId(null); }, [infoOpen]);
  if (!pub) return null;

  const roster = priv?.diy && typeof priv.diy === 'object' ? priv.diy : {};
  const banned = new Set(Array.isArray(priv?.diyBanned) ? priv.diyBanned : []);
  const limits = pub.diyCheck?.limits || null;
  const pack = bundle();
  const order = diySlotIds(pack);
  const tierOf = (id) => diySlot(id, pack)?.tier ?? null;
  const defaults = defaultDiyBring(order, { roster, banned: [...banned], limits, tierOf });
  const picks = pub.diyCheck?.picks;
  const inMap = !!(picks && Object.hasOwn(picks, myId));
  const mine = inMap ? picks[myId] : undefined;
  const confirmed = Array.isArray(mine) ? mine : null;
  const shown = confirmed ?? (picked ?? defaults);
  const canEdit = inMap && confirmed == null && !busy;
  const selected = new Set(shown);

  // Build one row per tier in data order (e.g. V 阶, VI 阶), preserving empty rows like the official prefab
  const tierSet = new Map();
  for (const id of order) {
    const tier = tierOf(id);
    if (tier == null) continue;
    if (!tierSet.has(tier)) tierSet.set(tier, []);
    if (roster[id]) tierSet.get(tier).push(id);
  }
  const groups = [...tierSet.entries()].map(([tier, ids]) => ({ tier, ids }));

  const caps = limits ? Object.values(limits).filter((v) => Number.isInteger(v)) : [];
  const n = caps.length && caps.every((c) => c === caps[0]) ? caps[0] : (caps[0] ?? 2);

  const toggle = (id) => {
    if (!canEdit || banned.has(id)) return;
    const cur = picked ?? defaults;
    if (cur.includes(id)) { setPicked(cur.filter((x) => x !== id)); return; }
    const tier = tierOf(id);
    const cap = diyBringCap(limits, tier);
    const count = cur.filter((x) => tierOf(x) === tier).length;
    if (cap != null && count >= cap) return;
    setPicked([...cur, id]);
  };

  const confirm = async (slots) => {
    if (!canEdit) return;
    setBusy(true);
    setPicked(slots);
    await actions.diyBring(slots);
    setBusy(false);
  };

  const players = sortedPlayers(pub);
  const readyN = players.filter((p) => Array.isArray(picks?.[p.playerId])).length;
  const allReady = players.length > 0 && readyN >= players.length;

  const listBack = outerUrl('player_list_back');
  const listDec = outerUrl('player_list_back_dec');
  const listDecBack = outerUrl('player_list_dec_back');
  const tipsArt = outerUrl('tips');
  const emptyArt = outerUrl('empty');
  const numBgArt = outerUrl('num_bg');
  const docColorArt = outerUrl('doc_color');
  const frameBracketArt = outerUrl('img_player_list_frame');
  const confirmBgArt = outerUrl('btn_confirm');

  const statusNode = confirmed != null ? html`<div class="dturn is-done">
    <span class="dturn__txt">
      <b>${confirmed.length ? t('已确认带入 {n} 名干员', { n: confirmed.length }) : t('已确认不带入自选')}</b>
      <span>${allReady ? t('全员就绪 · 正在进入模拟…') : t('等待其他博士确认…')}</span>
    </span>
    <${Icon} name="hourglass" class="dturn__glass" />
  </div>` : null;

  const infoModel = infoOpen ? matchInfoModel(pub, {
    bonds: data.list('bonds'), chess: (id) => data.lookup('chess', id), mode: gd.config?.modes?.[pub.modeId],
  }) : null;

  return html`<div class=${cx('screen brief diy-check', confirmed != null && 'is-confirmed', statusNode && 'has-status')} data-testid="diy-check">
    <div class="brief__bg" aria-hidden="true"></div>
    <${StepHeader} step=${pregameStepIndex(gd.config, 'CUSTOM_CHECK')} of=${pregameStepCount(gd.config)}
      title=${t('选择自编')} micro="SQUAD // CUSTOM CHECK" pub=${pub}
      total=${phaseTotalSeconds(pub, gd.config)} onExit=${() => setExit(true)}
      extra=${html`<button type="button" class="stephead__info" data-testid="diy-info-open" aria-haspopup="dialog" onClick=${() => setInfoOpen(true)}
        title=${t('本局信息')}><${Icon} name="search" /><span>${t('本局信息')}</span></button>`}
      status=${statusNode} />

    <div class="diy-choose__stage">
      <aside class="diy-choose__players" aria-label=${t('同盟成员')}
        style=${[listBack && `--pf-plist-bg:url("${listBack}")`, listDecBack && `--pf-plist-mesh:url("${listDecBack}")`].filter(Boolean).join(';') || null}>
        <div class="diy-choose__plist-head" aria-hidden="true">
          ${listDec ? html`<img src=${listDec} alt="" draggable=${false} />`
            : html`<span>ALLIANCE // CUSTOM SQUAD</span>`}
        </div>
        <div class="diy-choose__plist">
          ${players.map((p) => html`<${DiyPlayerCard} key=${p.playerId} p=${p} myId=${myId} picks=${picks}
            namecard=${resolvePlayerNamecard(p, { myId, myNamecard, roomSeats, profile: rawProfile })} gd=${gd} />`)}
        </div>
      </aside>

      <main class="diy-choose__main">
        <div class=${cx('diy-choose__bracket', confirmed != null && 'is-lit')} aria-hidden="true">
          <i class="diy-choose__bline"></i>
          <i class="diy-choose__bdot"></i>
          <i class="diy-choose__bline"></i>
        </div>

        <div class="diy-choose__levels">
          ${groups.length === 0 ? html`<p class="diy-check__empty">${t('尚未编入自选干员')}</p>` : groups.map((g) => {
            const cap = diyBringCap(limits, g.tier);
            const got = g.ids.filter((id) => selected.has(id)).length;
            const empty = g.ids.length === 0;
            const markName = `diy_choose_level_icon_${g.tier}_${empty ? 'g' : 'c'}`;
            const markUrl = outerUrl(markName);
            return html`<section key=${g.tier} class=${cx('diy-level', `diy-level--t${g.tier}`, empty && 'is-empty', got > 0 && 'is-picked')}
              style=${[docColorArt && `--pf-doc-grad:url("${docColorArt}")`, numBgArt && `--pf-num-bg:url("${numBgArt}")`].filter(Boolean).join(';') || null}>
              <div class="diy-level__tint" aria-hidden="true"></div>
              <div class="diy-level__mark" aria-hidden="true">
                ${markUrl ? html`<img src=${markUrl} alt="" draggable=${false} />`
                  : html`<span class="diy-level__roman num">${ROMAN[g.tier] || g.tier}</span>`}
              </div>
              <h2 class="diy-level__tag">
                <${TierChip} tier=${g.tier} size="sm" />
                <span class="num">${ROMAN[g.tier] || g.tier}</span>
                <span>${t('阶')}</span>
              </h2>
              ${cap != null ? html`<div class="diy-level__counter num" aria-label=${t('已选 {got}/{cap}', { got, cap })}>
                <b class=${cx(got > 0 && 'is-on')}>${got}</b><small>/${cap}</small>
              </div>` : null}
              ${empty
                ? html`<div class="diy-level__empty">
                    ${emptyArt ? html`<img src=${emptyArt} alt="" aria-hidden="true" draggable=${false} />` : null}
                    <span>${t('尚未编入自选干员')}</span>
                  </div>`
                : html`<div class="diy-level__cards">
                    ${g.ids.map((id) => html`<${DiyChooseCard} key=${id} slotId=${id} tier=${g.tier} pick=${roster[id]}
                      pack=${pack} ops=${ops} on=${selected.has(id)} grey=${banned.has(id)}
                      canEdit=${canEdit} onToggle=${() => toggle(id)} />`)}
                  </div>`}
            </section>`;
          })}
        </div>
      </main>
    </div>

    <footer class="brief__foot diy-choose__foot">
      <div class="diy-choose__tips" style=${tipsArt ? `--pf-tips:url("${tipsArt}")` : null}>
        <p class="diy-check__lead">
          <span>${t('每阶至多带入 {n} 名，未选择的干员不会进入本次模拟', { n })}</span>
          ${!pub.diyCheck?.untimed ? html` · <span class="diy-check__hint">${t('超时未确认时，按槽位顺序自动带入')}</span>` : null}
        </p>
      </div>
      <div class="diy-choose__actions">
        <div class="diy-ready" style=${frameBracketArt ? `--pf-rframe:url("${frameBracketArt}")` : null}>
          <span class="brief-ready__pips">${players.map((p) => html`<i key=${p.playerId} class=${cx(Array.isArray(picks?.[p.playerId]) && 'on', p.playerId === myId && 'me')} title=${p.name}></i>`)}</span>
          <span class="diy-ready__txt">${t('已就绪')}<b class="num">${readyN}</b><span class="num">/${players.length}</span></span>
        </div>
        <${Button} variant="ghost" size="lg" data-testid="diy-check-none" disabled=${!canEdit} onClick=${() => confirm([])}>${t('不带入自选')}<//>
        <${Button} variant="primary" size="xl" class=${cx('brief-go', 'diy-confirm', confirmBgArt && 'has-art')}
          style=${confirmBgArt ? `--pf-btn-confirm:url("${confirmBgArt}")` : null}
          data-testid="diy-check-confirm" icon=${confirmed ? 'check' : inMap ? 'play' : 'eye'}
          active=${!!confirmed} loading=${busy} disabled=${!canEdit}
          onClick=${() => confirm(shown)}>${confirmed ? t('已就绪') : inMap ? t('确认编队') : t('观战中')}<//>
      </div>
    </footer>

    <${MatchInfoDialog} open=${infoOpen} onClose=${() => setInfoOpen(false)} model=${infoModel}
      status=${confirmed ? { text: t('已确认自选编队'), tone: 'mint', secs: null } : null}
      onBond=${(id) => setBondId(id)} />
    <${MatchBondDialog} bondId=${bondId} onClose=${() => setBondId(null)} />
    <${ExitModal} open=${exit} onClose=${() => setExit(false)} solo=${solo} />
  </div>`;
}
