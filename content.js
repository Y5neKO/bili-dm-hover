// 内容脚本: 拉取 seg.so 建立弹幕->midHash 映射,悬停右侧弹幕列表面板时还原发送者
// 说明: 新版播放器滚动弹幕为 wasm/canvas 渲染,DOM 中无单条弹幕元素,悬停仅支持右侧弹幕列表
// crc.js 先于本文件注入,提供 crackUid()

(() => {
  const SEG_MAX = 30;      // 最多拉取的分段数(每段 360 秒)
  const dmMap = new Map(); // `${content}|${sec}` -> [midHash, ...]
  let loadState = 'idle';  // idle / loading / ready / error
  let loadErr = '';

  // ---------- protobuf 解码(已对照 Python 版字段映射验证) ----------
  function varint(b, p) {
    let r = 0, s = 0;
    while (p < b.length) {
      const c = b[p]; r += (c & 0x7f) * Math.pow(2, s); p++;
      if (!(c & 0x80)) break;
      s += 7;
    }
    return [r, p];
  }

  function decodeSeg(buf) {
    const d = new Uint8Array(buf);
    const td = new TextDecoder('utf-8');
    const items = [];
    let p = 0;
    while (p < d.length) {
      let tag; [tag, p] = varint(d, p);
      const fn = tag >> 3, wt = tag & 7;
      if (wt === 2) {
        let ln; [ln, p] = varint(d, p);
        if (fn === 1) { // repeated DanmakuElem
          const item = d.subarray(p, p + ln);
          p += ln;
          items.push(decodeElem(item, td));
        } else {
          p += ln;
        }
      } else if (wt === 0) { [, p] = varint(d, p); }
      else if (wt === 5) { p += 4; }
      else if (wt === 1) { p += 8; }
      else { break; }
    }
    return items;
  }

  function decodeElem(d, td) {
    const it = { progress: 0, midHash: '', content: '' };
    let p = 0;
    while (p < d.length) {
      let tag; [tag, p] = varint(d, p);
      const fn = tag >> 3, wt = tag & 7;
      if (wt === 0) {
        let v; [v, p] = varint(d, p);
        if (fn === 2) it.progress = v;
      } else if (wt === 2) {
        let ln; [ln, p] = varint(d, p);
        const s = td.decode(d.subarray(p, p + ln));
        p += ln;
        if (fn === 6) it.midHash = s;
        else if (fn === 7) it.content = s;
      } else if (wt === 5) { p += 4; }
      else if (wt === 1) { p += 8; }
      else { break; }
    }
    return it;
  }

  // ---------- 数据加载(带持久缓存,防风控) ----------
  const SEG_TTL = 24 * 3600 * 1000;      // 弹幕缓存 24h
  const USER_PERSIST_TTL = 7 * 24 * 3600 * 1000;

  // ---------- 增量刷新 ----------
  // 缓存是快照,新发弹幕不在其中;悬停 miss 时按需拉该弹幕时间所在的单个分段
  const INC_MIN_INTERVAL = 2 * 60 * 1000;
  const incRefreshedAt = {}; // segIdx -> timestamp
  let currentCid = null;

  function mergeItems(items) {
    let added = 0;
    for (const it of items) {
      if (!it.midHash || !it.content) continue;
      const sec = Math.floor(it.progress / 1000);
      for (const c of new Set([it.content, normalize(it.content)])) {
        const key = `${c}|${sec}`;
        const arr = dmMap.get(key);
        if (arr) { if (!arr.includes(it.midHash)) { arr.push(it.midHash); added++; } }
        else { dmMap.set(key, [it.midHash]); added++; }
      }
    }
    return added;
  }

  async function updateSegCache(cid) {
    try {
      const all = await chrome.storage.local.get(null);
      const segKeys = Object.keys(all).filter((k) => k.startsWith('seg:')).sort((a, b) => (all[a].t || 0) - (all[b].t || 0));
      while (segKeys.length >= 2) {
        await chrome.storage.local.remove(segKeys.shift());
      }
      await chrome.storage.local.set({ ['seg:' + cid]: { t: Date.now(), map: [...dmMap] } }).catch(() => {});
      document.documentElement.dataset.bdmState = 'ready:' + dmMap.size;
    } catch (e) { /* ignore */ }
  }

  async function incrementalFetch(sec) {
    if (!currentCid) return false;
    const segIdx = Math.floor(sec / 360) + 1;
    if (segIdx > SEG_MAX) return false;
    if (Date.now() - (incRefreshedAt[segIdx] || 0) < INC_MIN_INTERVAL) return false;
    if (Date.now() < await getBlockUntil()) return false;
    incRefreshedAt[segIdx] = Date.now();
    try {
      const resp = await fetch(
        `https://api.bilibili.com/x/v2/dm/web/seg.so?type=1&oid=${currentCid}&segment_index=${segIdx}`,
        { credentials: 'include' }
      );
      if (!resp.ok) {
        if (resp.status === 412 || resp.status === 403) await markBlocked();
        return false;
      }
      const buf = await resp.arrayBuffer();
      if (buf.byteLength < 10) return false;
      const added = mergeItems(decodeSeg(buf));
      if (added) await updateSegCache(currentCid);
      return true;
    } catch (e) {
      return false;
    }
  }
  async function getBlockUntil() {
    try {
      const { blockedUntil } = await chrome.storage.local.get('blockedUntil');
      return blockedUntil || 0;
    } catch (e) { return 0; }
  }

  async function markBlocked() {
    try {
      await chrome.storage.local.set({ blockedUntil: Date.now() + 30 * 60 * 1000 });
    } catch (e) { /* ignore */ }
  }

  async function loadDanmaku(cid, force = false) {
    const cacheKey = 'seg:' + cid;
    if (!force) {
      try {
        const { [cacheKey]: c } = await chrome.storage.local.get(cacheKey);
        if (c && Date.now() - c.t < SEG_TTL && c.map && c.map.length) {
          dmMap.clear();
          for (const [k, v] of c.map) dmMap.set(k, v);
          currentCid = cid;
          loadState = 'ready';
          document.documentElement.dataset.bdmState = 'cache:' + dmMap.size;
          return;
        }
      } catch (e) { /* 缓存异常则正常拉取 */ }
    }

    const blockedUntil = await getBlockUntil();
    if (Date.now() < blockedUntil && !force) {
      loadState = 'error';
      loadErr = `风控冷却中,剩 ${Math.ceil((blockedUntil - Date.now()) / 60000)} 分钟,期间不发请求`;
      document.documentElement.dataset.bdmState = `cooldown:${Math.ceil((blockedUntil - Date.now()) / 60000)}min`;
      return;
    }

    dmMap.clear();
    loadState = 'loading';
    currentCid = cid;
    for (let seg = 1; seg <= SEG_MAX; seg++) {
      let items = [];
      try {
        const resp = await fetch(
          `https://api.bilibili.com/x/v2/dm/web/seg.so?type=1&oid=${cid}&segment_index=${seg}`,
          { credentials: 'include' }
        );
        if (!resp.ok) {
          if (resp.status === 412 || resp.status === 403) {
            await markBlocked();
            loadErr = `被风控(${resp.status}),冷却30分钟后再试`;
          }
          break;
        }
        const buf = await resp.arrayBuffer();
        if (buf.byteLength < 10) break; // 空段(超出视频长度)返回极小 body
        items = decodeSeg(buf);
        if (!items.length) break;
      } catch (e) {
        loadErr = String(e);
        break;
      }
      mergeItems(items);
      await new Promise((r) => setTimeout(r, 300)); // 分段间隔,降低风控概率
    }
    loadState = dmMap.size ? 'ready' : 'error';
    if (loadState === 'error') loadErr = loadErr || '未拉取到弹幕数据(可能被风控,可点击插件图标管理缓存)';
    // 调试: 控制台查看 document.documentElement.dataset.bdmState
    document.documentElement.dataset.bdmState = loadState + ':' + dmMap.size + (loadErr ? ':' + loadErr : '');

    // 写缓存(只保留最近 2 个视频,防撑爆 storage)
    if (loadState === 'ready') await updateSegCache(cid);
  }

  // 规范化: 去零宽字符、合并空白
  function normalize(s) {
    return s.replace(/[​‌‍﻿]/g, '').replace(/\s+/g, ' ').trim();
  }

  // 模糊查找: 规范化内容 + 时间±1秒
  function fuzzyFind(content, sec) {
    const nc = normalize(content);
    const probe = [];
    for (const d of [sec - 1, sec, sec + 1]) {
      probe.push(`${nc}|${d}`, `${content}|${d}`);
    }
    for (const k of probe) {
      if (dmMap.has(k)) return dmMap.get(k);
    }
    return null;
  }

  // 从 URL 解析视频标识
  function parseUrl() {
    const m = location.pathname.match(/\/video\/(BV[0-9A-Za-z]+)/);
    if (m) return { type: 'video', id: m[1], p: new URLSearchParams(location.search).get('p') || '1' };
    const e = location.pathname.match(/\/bangumi\/play\/ep(\d+)/);
    if (e) return { type: 'ep', id: e[1] };
    return null;
  }

  async function fetchCid() {
    const t = parseUrl();
    if (!t) return null;
    // cid 永久缓存(视频cid不会变)
    const ck = 'cid:' + t.type + ':' + t.id + ':' + t.p;
    try {
      const { [ck]: c } = await chrome.storage.local.get(ck);
      if (c) return c;
    } catch (e) { /* ignore */ }
    try {
      if (t.type === 'video') {
        const resp = await fetch(`https://api.bilibili.com/x/web-interface/view?bvid=${t.id}`, { credentials: 'include' });
        const r = await resp.json();
        if (r.code !== 0) return null;
        const pages = r.data.pages || [];
        const pg = pages[parseInt(t.p, 10) - 1] || pages[0];
        const cid = pg ? pg.cid : null;
        if (cid) chrome.storage.local.set({ [ck]: cid }).catch(() => {});
        return cid;
      }
      const resp = await fetch(`https://api.bilibili.com/pgc/view/web/season?ep_id=${t.id}`, { credentials: 'include' });
      const r = await resp.json();
      if (r.code !== 0) return null;
      const ep = (r.result.episodes || []).find((x) => String(x.id) === t.id);
      const cid = ep ? ep.cid : null;
      if (cid) chrome.storage.local.set({ [ck]: cid }).catch(() => {});
      return cid;
    } catch (e) {
      return null;
    }
  }

  let loadedKey = '';
  async function initLoad(force = false) {
    const t = parseUrl();
    if (!t) return;
    const key = `${t.type}:${t.id}:${t.p}`;
    if (!force && key === loadedKey) return;
    loadedKey = key;
    const cid = await fetchCid();
    if (!cid) {
      if (loadState === 'idle') {
        loadState = 'error';
        loadErr = '获取cid失败(限流或非视频页)';
        document.documentElement.dataset.bdmState = 'no-cid';
      }
      return;
    }
    loadDanmaku(cid, force);
  }

  // popup「刷新当前视频弹幕」消息
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === 'bdm-refresh') initLoad(true);
  });

  // SPA 路由/换P 监听
  setInterval(initLoad, 2000);
  initLoad();

  // ---------- hash 解析 ----------
  const hashCache = new Map();
  (async () => {
    try {
      const { hashCache: saved } = await chrome.storage.local.get('hashCache');
      if (saved) for (const [k, v] of Object.entries(saved)) hashCache.set(k, v);
    } catch (e) { /* ignore */ }
  })();

  let saveTimer = null;
  function persistHashCache() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try {
        // 上限 5000 条,防撑爆 storage
        let entries = [...hashCache];
        if (entries.length > 5000) entries = entries.slice(-5000);
        chrome.storage.local.set({ hashCache: Object.fromEntries(entries) }).catch(() => {});
      } catch (e) { /* ignore */ }
      saveTimer = null;
    }, 3000);
  }

  function resolveUids(hash) {
    let v = hashCache.get(hash);
    if (v === undefined) {
      const uids = crackUid(hash).filter((u) => u > 0 && u < 10000000000).slice(0, 5);
      hashCache.set(hash, uids);
      persistHashCache();
      v = uids;
    }
    return v;
  }

  // ---------- 用户信息查询(持久缓存) ----------
  const userCache = new Map();
  const pendingUsers = new Map();
  let userSaveTimer = null;

  (async () => {
    try {
      const { userCacheP } = await chrome.storage.local.get('userCacheP');
      if (userCacheP) for (const [k, v] of Object.entries(userCacheP)) userCache.set(Number(k), v);
    } catch (e) { /* ignore */ }
  })();

  function persistUsers() {
    if (userSaveTimer) return;
    userSaveTimer = setTimeout(() => {
      userSaveTimer = null;
      try {
        const now = Date.now();
        const obj = {};
        for (const [uid, v] of userCache) {
          // 用户不存在(neg)也持久化,避免反复查询
          if (now - v.t < (v.neg ? CARD_FAIL_TTL : USER_PERSIST_TTL)) obj[uid] = v;
        }
        chrome.storage.local.set({ userCacheP: obj }).catch(() => {});
      } catch (e) { /* ignore */ }
    }, 5000);
  }

  // card 风控码: 失败结果也要缓存,否则反复 hover 反复请求
  const RISK_CODES = [-352, -412, -403, -799];
  const CARD_FAIL_TTL = 5 * 60 * 1000;

  async function fetchUser(uid) {
    const now = Date.now();
    const hit = userCache.get(uid);
    if (hit && now - hit.t < (hit.neg ? CARD_FAIL_TTL : USER_PERSIST_TTL)) return hit.d;
    if (pendingUsers.has(uid)) return pendingUsers.get(uid);

    // 全局风控冷却期不发 card 请求
    if (Date.now() < await getBlockUntil()) {
      return { error: '风控冷却中' };
    }

    const p = fetch(`https://api.bilibili.com/x/web-interface/card?mid=${uid}&photo=true`, {
      credentials: 'include'
    })
      .then((r) => r.json())
      .then((json) => {
        if (RISK_CODES.includes(json.code)) {
          // 风控: 短期负缓存
          userCache.set(uid, { t: now, d: { error: `风控拦截(code ${json.code})` }, neg: true });
          persistUsers();
          return userCache.get(uid).d;
        }
        if (json.code !== 0) {
          // 用户不存在(CRC碰撞过滤): 长期缓存
          userCache.set(uid, { t: now, d: null, neg: true });
          persistUsers();
          return null;
        }
        const d = json.data || {};
        const c = d.card || {};
        return {
          mid: c.mid,
          name: c.name,
          face: (c.face || '').replace(/^http:/, 'https:'),
          sign: c.sign,
          level: d.level_info && d.level_info.current_level,
          follower: d.follower,
          vip: c.vipStatus === 1 ? 1 : 0,
          official: (c.official_verify && c.official_verify.type === 1) ? '个人认证'
            : (c.official_verify && c.official_verify.type === 0) ? '机构认证' : ''
        };
      })
      .then((d) => {
        if (d && !d.error && !userCache.has(uid)) {
          userCache.set(uid, { t: Date.now(), d });
          persistUsers();
        }
        return d;
      })
      .catch(() => ({ error: '网络请求失败' }))
      .finally(() => pendingUsers.delete(uid));

    pendingUsers.set(uid, p);
    return p;
  }

  async function resolveHash(hash) {
    const uids = resolveUids(hash);
    if (!uids.length) return { users: [] };
    const infos = await Promise.all(uids.map((u) => fetchUser(u)));
    const users = infos.filter((u) => u && !u.error);
    const err = infos.some((u) => u && u.error) ? '部分查询失败' : '';
    return { users, err };
  }

  // ---------- Tooltip ----------
  injectStyle();
  const tip = createTip();
  let currentKey = null;
  let pinnedHide = null;

  function injectStyle() {
    const style = document.createElement('style');
    style.textContent = `
.bdm-tip {
  position: fixed; z-index: 2147483600; pointer-events: auto; cursor: default;
  max-width: 320px; padding: 10px 12px;
  background: rgba(18,18,23,.96); color: #e8e8ec;
  border: 1px solid rgba(255,255,255,.14); border-radius: 8px;
  font: 12px/1.5 -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif;
  box-shadow: 0 4px 18px rgba(0,0,0,.45);
  display: none; will-change: transform;
}
.bdm-tip.show { display: block; }
.bdm-head { display: flex; align-items: center; gap: 8px; }
.bdm-face { width: 36px; height: 36px; border-radius: 50%; flex: none; object-fit: cover; background:#333; }
.bdm-name { font-weight: 600; font-size: 13px; color: #fff; }
.bdm-sub { color: #9aa0a8; font-size: 11px; margin-top: 1px; }
.bdm-sign { margin-top: 6px; color: #b9bfca; font-size: 11px;
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.bdm-content { margin-top: 6px; padding-top: 6px; border-top: 1px solid rgba(255,255,255,.1);
  color: #6bc1ff; font-size: 11px; }
.bdm-warn { margin-top: 6px; color: #ffb027; font-size: 11px; }
.bdm-err { color: #ff6b6b; font-size: 11px; }
.bdm-loading { color: #9aa0a8; font-size: 11px; }
.bdm-actions { margin-top: 8px; padding-top: 7px; border-top: 1px solid rgba(255,255,255,.1);
  display: flex; gap: 14px; }
.bdm-actions a, .bdm-copy { color: #6bc1ff; text-decoration: none; cursor: pointer; font-size: 11px; }
.bdm-actions a:hover, .bdm-copy:hover { color: #9dd6ff; text-decoration: underline; }
`;
    document.documentElement.appendChild(style);
  }

  function createTip() {
    const el = document.createElement('div');
    el.className = 'bdm-tip';
    document.documentElement.appendChild(el);
    return el;
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function fmtNum(n) {
    if (n == null) return '';
    if (n >= 100000000) return (n / 100000000).toFixed(1).replace(/\.0$/, '') + '亿';
    if (n >= 10000) return (n / 10000).toFixed(1).replace(/\.0$/, '') + '万';
    return String(n);
  }

  function positionTip(x, y) {
    const pad = 14, tw = tip.offsetWidth, th = tip.offsetHeight;
    let left = x + pad, top = y + pad;
    if (left + tw > innerWidth - 8) left = x - tw - pad;
    if (top + th > innerHeight - 8) top = y - th - pad;
    tip.style.left = left + 'px';
    tip.style.top = top + 'px';
  }

  function showTip(html, x, y) {
    tip.innerHTML = html;
    tip.classList.add('show');
    positionTip(x, y);
  }

  function hideTip() {
    tip.classList.remove('show');
    currentKey = null;
  }

  function renderUser(u, idx) {
    const h = [];
    h.push('<div class="bdm-head">');
    if (u.face) h.push(`<img class="bdm-face" src="${esc(u.face)}">`);
    h.push('<div>');
    h.push(`<div class="bdm-name">${esc(u.name || '未知用户')}${u.vip ? ' <span style="color:#f25d8e">[大会员]</span>' : ''}</div>`);
    const subs = [`UID: ${esc(u.mid)}`];
    if (u.level != null) subs.push(`Lv${u.level}`);
    if (u.follower != null) subs.push(`粉丝 ${fmtNum(u.follower)}`);
    h.push(`<div class="bdm-sub">${esc(subs.join(' · '))}</div>`);
    h.push('</div></div>');
    if (u.sign) h.push(`<div class="bdm-sign">${esc(u.sign)}</div>`);
    if (u.official) h.push(`<div class="bdm-warn">${esc(u.official)}</div>`);
    h.push('<div class="bdm-actions">');
    h.push(`<a href="https://space.bilibili.com/${esc(u.mid)}" target="_blank" rel="noopener noreferrer">查看空间</a>`);
    h.push(`<span class="bdm-copy" data-uid="${esc(u.mid)}">复制UID</span>`);
    h.push('</div>');
    if (idx > 0) h.push('<div class="bdm-warn">CRC碰撞候选之一</div>');
    return h.join('');
  }

  function render(key, contentText, x, y, res) {
    const h = [];
    if (!res) {
      h.push('<div class="bdm-loading">查询中…</div>');
    } else if (res.error) {
      h.push(`<div class="bdm-err">${esc(res.error)}</div>`);
    } else if (!res.users || !res.users.length) {
      h.push('<div class="bdm-err">未匹配到有效用户(CRC还原失败或候选均不存在)</div>');
    } else {
      // 多候选完整展示,每个都可点击
      res.users.forEach((u, i) => h.push(renderUser(u, i)));
      if (res.users.length > 1) {
        h.push('<div class="bdm-warn">共 ' + res.users.length + ' 个CRC碰撞候选,请自行判断</div>');
      }
    }
    h.push(`<div class="bdm-content">弹幕: ${esc(contentText)}</div>`);
    showTip(h.join(''), x, y);
  }

  function showRow(row, x, y) {
    // 面板行: 时间 mm:ss + 内容(title 属性,与 seg.so 数据一致)
    const timeEl = row.querySelector('.dm-info-time');
    const dmEl = row.querySelector('.dm-info-dm');
    const content = (dmEl && (dmEl.title || dmEl.textContent)).trim();
    const t = timeEl && timeEl.textContent.trim();
    if (!content || !t) return;
    const m = t.match(/^(\d+):(\d+)$/);
    if (!m) return;
    const sec = parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
    const key = `${content}|${sec}`;

    if (loadState === 'loading') {
      render(key, content, x, y, { error: '弹幕数据加载中,请稍后再悬停' });
      return;
    }
    if (loadState === 'error') {
      render(key, content, x, y, { error: loadErr });
      return;
    }

    const hashes = dmMap.get(key) || fuzzyFind(content, sec);
    if (currentKey !== key) {
      currentKey = key;
      if (!hashes) {
        // 缓存快照里没有(可能是新发弹幕) -> 增量拉取该时间所在分段
        render(key, content, x, y, null);
        incrementalFetch(sec).then(() => {
          if (currentKey !== key) return;
          const h2 = dmMap.get(key) || fuzzyFind(content, sec);
          if (!h2) {
            render(key, content, x, y, { error: '数据中无此弹幕(B站已屏蔽或未收录)' });
            return;
          }
          resolveHashes(key, content, x, y, h2);
        });
        return;
      }
      resolveHashes(key, content, x, y, hashes);
    } else if (tip.classList.contains('show')) {
      positionTip(x, y);
    }
  }

  function resolveHashes(key, content, x, y, hashes) {
    render(key, content, x, y, null);
    Promise.all(hashes.map((h) => resolveHash(h))).then((results) => {
      if (currentKey !== key) return;
      // 多个同内容同秒弹幕: 合并所有候选用户
      const merged = [];
      for (const r of results) for (const u of (r.users || [])) {
        if (!merged.some((m) => m.mid === u.mid)) merged.push(u);
      }
      render(key, content, x, y, { users: merged.slice(0, 3) });
    });
  }

  // ---------- 面板行悬停(事件委托,支持移入卡片点击) ----------
  let hideTimer = null;
  function scheduleHide() {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(hideTip, 400);
  }
  function cancelHide() { clearTimeout(hideTimer); }

  document.addEventListener('mouseover', (e) => {
    const row = e.target && e.target.closest && e.target.closest('.dm-info-row');
    if (row) {
      cancelHide();
      showRow(row, e.clientX, e.clientY);
    } else if (!(e.target.closest && e.target.closest('.bdm-tip'))) {
      hideTip();
    }
  });

  document.addEventListener('mouseout', (e) => {
    const row = e.target && e.target.closest && e.target.closest('.dm-info-row');
    if (!row) return;
    const toTip = e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('.bdm-tip');
    const toRow = e.relatedTarget && row.contains(e.relatedTarget);
    if (!toTip && !toRow) scheduleHide();
  });

  // 鼠标进入卡片: 保持显示;离开卡片: 关闭
  tip.addEventListener('mouseenter', cancelHide);
  tip.addEventListener('mouseleave', hideTip);

  // 卡片内动作: 复制 UID
  tip.addEventListener('click', (e) => {
    const c = e.target && e.target.closest && e.target.closest('.bdm-copy');
    if (!c) return;
    e.preventDefault();
    navigator.clipboard.writeText(c.dataset.uid || '').then(() => {
      c.textContent = '已复制';
      setTimeout(() => { c.textContent = '复制UID'; }, 1500);
    }).catch(() => {});
  });

  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideTip(); });
})();
