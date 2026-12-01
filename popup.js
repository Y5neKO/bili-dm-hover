// popup: 缓存管理面板
const SEG_TTL = 24 * 3600 * 1000;

function fmtT(t) {
  const d = Date.now() - t;
  if (d < 60000) return '刚刚';
  if (d < 3600000) return Math.floor(d / 60000) + ' 分钟前';
  if (d < 86400000) return Math.floor(d / 3600000) + ' 小时前';
  return Math.floor(d / 86400000) + ' 天前';
}

async function render() {
  const all = await chrome.storage.local.get(null);

  // 风控状态
  const bu = all.blockedUntil || 0;
  const cd = document.getElementById('cooldown');
  if (Date.now() < bu) {
    cd.className = 'sec warn';
    cd.innerHTML = `风控冷却中: 剩 <b>${Math.ceil((bu - Date.now()) / 60000)}</b> 分钟(期间不发弹幕/用户请求)`;
  } else {
    cd.className = 'sec';
    cd.innerHTML = '风控状态: <b>正常</b>';
  }

  // 缓存计数(区分有效卡片与碰撞/失败记录)
  const hc = all.hashCache ? Object.keys(all.hashCache).length : 0;
  const uc = Object.values(all.userCacheP || {});
  const valid = uc.filter((v) => v && !v.neg).length;
  const neg = uc.length - valid;
  document.getElementById('counts').innerHTML =
    `缓存: <b>${hc}</b> 条hash还原 · <b>${valid}</b> 张用户卡片` +
    (neg ? ` · <b>${neg}</b> 条碰撞/失败记录` : '');

  // 弹幕缓存列表
  const list = document.getElementById('segList');
  const segs = Object.entries(all).filter(([k]) => k.startsWith('seg:'));
  list.innerHTML = segs.length ? '' : '<div class="empty">暂无弹幕缓存(打开视频页后自动生成)</div>';
  for (const [k, v] of segs) {
    if (!v) continue;
    const count = v.items ? v.items.reduce((n, it) => n + it[2].length, 0) : (v.map ? v.map.length : 0);
    const cid = k.slice(4);
    const expired = Date.now() - v.t > SEG_TTL;
    const row = document.createElement('div');
    row.className = 'row';
    row.innerHTML =
      `<div><span class="cid">cid ${cid}</span>` +
      `<span class="meta">${count} 条 · ${fmtT(v.t)}${expired ? ' · 已过期' : ''}</span></div>`;
    const del = document.createElement('button');
    del.textContent = '删除';
    del.onclick = async () => {
      await chrome.storage.local.remove(k);
      render();
    };
    row.appendChild(del);
    list.appendChild(row);
  }
}

// 刷新当前视频: 通知 content script 强制重拉
document.getElementById('refresh').onclick = async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.id) return;
  try {
    await chrome.tabs.sendMessage(tab.id, { type: 'bdm-refresh' });
    window.close();
  } catch (e) {
    alert('当前标签页没有插件脚本(仅支持 www.bilibili.com 视频页)');
  }
};

document.getElementById('clearCooldown').onclick = async () => {
  await chrome.storage.local.remove('blockedUntil');
  render();
};

document.getElementById('clearAll').onclick = async () => {
  if (!confirm('清空全部缓存?(弹幕数据/用户卡片/hash还原都会删除)')) return;
  await chrome.storage.local.clear();
  render();
};

render();
