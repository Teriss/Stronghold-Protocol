import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DANMAKU_LANES,
  estimateDanmakuWidthPx,
  scheduleDanmaku,
  activeDanmakuItems,
  ChatDanmaku,
} from '../../public/js/ui/chatDanmaku.js';
import { h, render } from '../../public/vendor/preact.module.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8');

describe('chat danmaku scheduling', () => {
  test('estimateDanmakuWidthPx grows without capping long messages', () => {
    const shortW = estimateDanmakuWidthPx('hi', 100, 17);
    const mediumW = estimateDanmakuWidthPx('左路注意防漏怪', 100, 17);
    const longW = estimateDanmakuWidthPx('这是一条非常长的测试消息'.repeat(12), 100, 17);
    assert.ok(shortW > 0);
    assert.ok(mediumW > shortW);
    assert.ok(longW > mediumW * 3);
  });

  test('scheduleDanmaku distributes rapid messages across free lanes and queues behind the earliest lane', () => {
    const lanes = Array(DANMAKU_LANES).fill(0);
    const now = 10_000;
    const assigned = [];
    for (let i = 1; i <= DANMAKU_LANES + 2; i++) {
      assigned.push(scheduleDanmaku(lanes, { seq: i, playerId: `p${i}`, text: `消息${i}`, receivedAt: now }, {
        now,
        stageWidth: 1920,
        remPx: 100,
      }));
    }
    // First DANMAKU_LANES messages each get their own lane starting immediately.
    assert.deepEqual(assigned.slice(0, DANMAKU_LANES).map((d) => d.lane), [0, 1, 2, 3]);
    for (let i = 0; i < DANMAKU_LANES; i++) assert.equal(assigned[i].startAt, now);

    // Overflow messages wait until a lane's tail clears the entry edge + gap.
    assert.ok(assigned[DANMAKU_LANES].startAt > now);
    assert.ok(assigned[DANMAKU_LANES + 1].startAt > now);
    assert.notEqual(assigned[DANMAKU_LANES].lane, assigned[DANMAKU_LANES + 1].lane);
  });

  test('scheduleDanmaku spreads sequential messages spaced past cooldown across all lanes', () => {
    const lanes = Array(DANMAKU_LANES).fill(0);
    const assigned = [];
    for (let i = 0; i < DANMAKU_LANES + 1; i++) {
      const t = 10_000 + i * 1200;
      assigned.push(scheduleDanmaku(lanes, { seq: i + 1, playerId: 'p1', text: '短消息', receivedAt: t }, {
        now: t,
        stageWidth: 1920,
        remPx: 100,
      }));
    }
    assert.deepEqual(assigned.map((d) => d.lane), [0, 1, 2, 3, 0]);
  });

  test('activeDanmakuItems tracks age, skips done items, and expires finished items', () => {
    const lanes = Array(DANMAKU_LANES).fill(0);
    const item = scheduleDanmaku(lanes, { seq: 1, playerId: 'p1', text: '测试弹幕', receivedAt: 1000 }, {
      now: 1000,
      stageWidth: 1200,
      remPx: 100,
    });
    const mid = item.startAt + 1500;
    const active = activeDanmakuItems([item], mid);
    assert.equal(active.length, 1);
    assert.equal(active[0].age, 1500);
    assert.deepEqual(activeDanmakuItems([{ ...item, done: true }], mid), []);
    assert.deepEqual(activeDanmakuItems([item], item.expiresAt), []);
  });

  test('adding or expiring a danmaku keeps mounted items animation-delay (--dm-age) frozen', () => {
    function makeNode(tag, text = '') {
      const node = {
        nodeType: tag === '#text' ? 3 : 1,
        tagName: tag.toUpperCase(),
        parentNode: null,
        childNodes: [],
        attrs: Object.create(null),
        style: { cssText: '' },
        data: text,
        get firstChild() { return this.childNodes[0] || null; },
        get nextSibling() {
          if (!this.parentNode) return null;
          const idx = this.parentNode.childNodes.indexOf(this);
          return idx >= 0 ? this.parentNode.childNodes[idx + 1] || null : null;
        },
        setAttribute(k, v) { this.attrs[k] = String(v); },
        removeAttribute(k) { delete this.attrs[k]; },
        addEventListener() {},
        removeEventListener() {},
        insertBefore(child, before) {
          if (child.parentNode) child.parentNode.removeChild(child);
          child.parentNode = this;
          const idx = before ? this.childNodes.indexOf(before) : -1;
          if (idx >= 0) this.childNodes.splice(idx, 0, child);
          else this.childNodes.push(child);
          return child;
        },
        appendChild(child) { return this.insertBefore(child, null); },
        removeChild(child) {
          const idx = this.childNodes.indexOf(child);
          if (idx >= 0) { this.childNodes.splice(idx, 1); child.parentNode = null; }
          return child;
        },
      };
      return node;
    }

    const origNow = Date.now;
    const origDoc = globalThis.document;
    let fakeNow = 10_000;
    Date.now = () => fakeNow;
    globalThis.document = {
      documentElement: null,
      createElement: (tag) => makeNode(tag),
      createElementNS: (_ns, tag) => makeNode(tag),
      createTextNode: (txt) => makeNode('#text', txt),
      querySelector: () => null,
    };

    const host = makeNode('div');
    try {
      const m1 = { seq: 1, playerId: 'p1', name: 'A', text: '第一条弹幕', receivedAt: 10_000 };
      const m2 = { seq: 2, playerId: 'p2', name: 'B', text: '第二条弹幕', receivedAt: 12_000 };
      const players = [{ playerId: 'p1', name: 'A', seat: 0 }, { playerId: 'p2', name: 'B', seat: 1 }];

      render(h(ChatDanmaku, { chatId: 'c1', messages: [m1], players, myId: 'p1' }), host);
      const stage = host.childNodes[0];
      assert.equal(stage.childNodes.length, 1);
      const item1El = stage.childNodes[0];
      const item1InitialStyle = item1El.style.cssText;
      assert.match(item1InitialStyle, /--dm-lane:0/);
      assert.match(item1InitialStyle, /--dm-age:0ms/);

      // 2s later a new danmaku arrives: existing item #1 must keep its frozen --dm-age and DOM node.
      fakeNow = 12_000;
      render(h(ChatDanmaku, { chatId: 'c1', messages: [m1, m2], players, myId: 'p1' }), host);
      assert.equal(stage.childNodes.length, 2);
      assert.equal(stage.childNodes[0], item1El);
      assert.equal(item1El.style.cssText, item1InitialStyle);
      const item2El = stage.childNodes[1];
      const item2InitialStyle = item2El.style.cssText;
      assert.match(item2InitialStyle, /--dm-lane:1/);
      assert.match(item2InitialStyle, /--dm-age:0ms/);

      // Later item #1 expires while #2 is still flying: #1 must vanish (and not respawn) and #2 must not jump.
      fakeNow = 19_000;
      render(h(ChatDanmaku, { chatId: 'c1', messages: [m1, m2], players, myId: 'p1' }), host);
      assert.equal(stage.childNodes.length, 1);
      assert.equal(stage.childNodes[0], item2El);
      assert.equal(item2El.style.cssText, item2InitialStyle);
    } finally {
      render(null, host);
      Date.now = origNow;
      if (origDoc === undefined) delete globalThis.document; else globalThis.document = origDoc;
    }
  });
});

describe('chat danmaku markup and CSS contract', () => {
  test('renders avatar + single-line unrestricted text and stays non-interactive over the HUD', () => {
    const js = read('public/js/ui/chatDanmaku.js');
    assert.match(js, /PlayerAvatar/);
    assert.match(js, /class="cdanmaku__text"/);

    const css = read('public/css/emotes.css');
    assert.match(css, /\.gm__hud > \.cdanmaku,\s*\.cdanmaku \* \{\s*pointer-events: none;\s*\}/);
    assert.match(css, /\.cdanmaku__item \{[^}]*max-width: none;[^}]*white-space: nowrap;/s);
    assert.match(css, /\.cdanmaku__text \{[^}]*white-space: nowrap;/s);
    assert.doesNotMatch(css, /\.cbubble/);
    assert.doesNotMatch(css, /-webkit-line-clamp/);
  });

  test('teamPanel renders emote bubbles only while MatchScreen mounts ChatDanmaku', () => {
    const tp = read('public/js/ui/teamPanel.js');
    assert.doesNotMatch(tp, /ChatBubble/);
    const game = read('public/js/screens/game.js');
    assert.match(game, /<ChatDanmaku|<chatDanmaku|ChatDanmaku/);
    assert.match(game, /\$\{ChatDanmaku\}/);
  });
});
