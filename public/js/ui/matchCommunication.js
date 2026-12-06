import { useEffect, useRef, useState } from '../../vendor/hooks.module.js';
import { CHAT_MAX_CHARS, chatText } from '../../../shared/chat.js';
import { html, Icon } from './components.js';
import { EmoteWheel } from './emotes.js';
import { PingMessageText } from './boardPing.js';
import { actions } from './gameActions.js';
import { t } from '../../../shared/i18n.js';
import { net } from '../net.js';
import { isSpectating, useStore } from '../store.js';

const cx = (...p) => p.flat().filter(Boolean).join(' ');
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });

export function MatchCommunication({ ended, spectator: spectatorProp = undefined }) {
  const chat = useStore((s) => s.chat);
  const myId = useStore((s) => s.me.playerId);
  const online = useStore((s) => s.connection.status === 'online');
  const isSpectator = useStore((s) => isSpectating(s.room, s.me.playerId));
  const spectator = spectatorProp ?? isSpectator;
  const [emoteOpen, setEmoteOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [readSeq, setReadSeq] = useState(0);
  const [stick, setStick] = useState(true);
  const barRef = useRef(null);
  const list = useRef(null);
  const composing = useRef(false);
  const pending = useRef(false);
  const messages = chat?.messages || [];
  const last = messages.at(-1)?.seq || 0;

  useEffect(() => {
    if (!historyOpen) return;
    setReadSeq(last);
    if (list.current && stick) list.current.scrollTop = list.current.scrollHeight;
  }, [last, historyOpen, stick]);

  useEffect(() => {
    if (!historyOpen) return undefined;
    const onDown = (e) => {
      if (barRef.current && e.target instanceof Node && barRef.current.contains(e.target)) return;
      setHistoryOpen(false);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') setHistoryOpen(false);
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [historyOpen]);

  const send = async (event) => {
    event.preventDefault();
    const text = chatText(draft);
    if (!text || composing.current || pending.current || !online || ended || !chat) return;
    pending.current = true;
    setSending(true);
    setError('');
    try {
      await net.request('g.chat', { matchId: chat.id, text });
      setDraft((current) => current === draft ? '' : current);
      setStick(true);
    } catch (err) {
      setError(err?.code === 'RATE' ? t('发送过快，请稍后再试') : t('消息发送失败，请重试'));
    } finally {
      pending.current = false;
      setSending(false);
    }
  };

  const unread = !historyOpen ? messages.filter((m) => m.seq > readSeq && m.playerId !== myId).length : 0;

  return html`<div class="match-chatbar" ref=${barRef}>
      <button type="button" class=${cx('match-chatbar__histbtn', historyOpen && 'is-open', unread > 0 && 'has-unread')}
        aria-expanded=${historyOpen ? 'true' : 'false'} aria-label=${historyOpen ? t('收起聊天记录') : t('展开聊天记录')}
        title=${historyOpen ? t('收起聊天记录') : t('展开聊天记录')} data-testid="chat-history-toggle"
        onClick=${() => {
          setHistoryOpen((v) => {
            const next = !v;
            if (next) setEmoteOpen(false);
            return next;
          });
        }}>
        <${Icon} name="chevronLeft" class="match-chatbar__histchev" />
        ${unread > 0 ? html`<span class="match-chatbar__unread num">${unread > 99 ? '99+' : unread}</span>` : null}
      </button>
      ${historyOpen ? html`<section class="match-chatbar__history" role="dialog" aria-label=${t('聊天记录')} data-testid="chat-history-panel">
        <ol class="match-chat__messages" ref=${list} aria-live="polite" onScroll=${(event) => {
          const el = event.currentTarget;
          setStick(el.scrollHeight - el.scrollTop - el.clientHeight < 24);
        }}>
          ${messages.length === 0 ? html`<li class="match-chat__empty">${t('暂无消息')}</li>` : null}
          ${messages.map((line) => html`<li key=${line.seq} class=${cx('match-chat__line', line.spectator && 'is-spectator')}>
            <div class="match-chat__meta"><b>${line.name}</b>${line.spectator ? html`<span class="match-chat__badge">${t('观众')}</span>` : null}<time>${timeFormat.format(line.at)}</time></div>
            <div dir="auto">${line.ping ? html`<${PingMessageText} ping=${line.ping} fallbackText=${line.text} />` : line.text}</div>
          </li>`)}
        </ol>
        ${error ? html`<div class="match-chat__error" role="status">${error}</div>` : null}
      </section>` : null}
      <form class="match-chatbar__form" onSubmit=${send}>
        <input type="text" class="match-chatbar__input" value=${draft} maxLength=${CHAT_MAX_CHARS * 2} autocomplete="off"
          disabled=${ended} aria-label=${t('聊天消息')} placeholder=${ended ? t('对局已结束') : t('输入消息')}
          onInput=${(event) => setDraft(event.currentTarget.value)}
          onCompositionStart=${() => { composing.current = true; }}
          onCompositionEnd=${() => { composing.current = false; }}
          onKeyDown=${(event) => {
            event.stopPropagation();
            if (event.key === 'Enter' && (event.isComposing || composing.current || event.keyCode === 229)) event.preventDefault();
            if (event.key === 'Escape' && !composing.current) {
              setHistoryOpen(false);
              event.currentTarget.blur();
            }
          }} />
        <button type="submit" class="gm__gear match-chatbar__send" aria-label=${t('发送')} title=${t('发送')}
          disabled=${ended || sending || !online || !chatText(draft)} data-testid="chat-send">
          <${Icon} name="send" />
        </button>
      </form>
      ${error && !historyOpen ? html`<div class="match-chatbar__err" role="status">${error}</div>` : null}
    </div>
    ${spectator ? null : html`<${EmoteWheel} open=${emoteOpen} onToggle=${(next) => {
      setEmoteOpen(next);
      if (next) setHistoryOpen(false);
    }} onSend=${actions.emote} disabled=${!online} iconOnly=${true} />`}`;
}
