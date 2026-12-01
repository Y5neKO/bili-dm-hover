# bili-dm-hover

B站视频弹幕发送者查询 Chrome 插件。悬停播放器右侧**弹幕列表面板**中的弹幕,实时还原发送者 UID 并显示用户卡片(昵称 / 头像 / 等级 / 粉丝数 / 签名),支持一键跳转用户空间、复制 UID。

> Chrome Extension: hover a danmaku in the bilibili player's danmaku list panel to identify its sender via CRC32 hash reversal.

![icon](icon128.png)

## 原理

B站每条弹幕都携带一个发送者哈希(`midHash`,8 位 hex),它是 **UID 十进制字符串的标准 CRC32 校验值**。CRC32 具备线性性质,可以逆向求解:

```
弹幕列表面板 (时间+内容)
        │  按 内容|秒 匹配
        ▼
seg.so 弹幕数据 (protobuf: 内容 / 时间 / midHash)
        │  CRC32 逆向 (彩虹表, ~5ms/条)
        ▼
候选 UID 列表 (弱碰撞, 通常 1~6 个)
        │  并发查询 x/web-interface/card
        │  (接口对不存在的 UID 返回错误码, 自动过滤碰撞)
        ▼
用户卡片 → 查看空间 / 复制UID
```

1. **数据获取**:页面加载后按分段拉取 `api.bilibili.com/x/v2/dm/web/seg.so`(每段 360s,手写 protobuf 解码,无第三方依赖),建立 `(弹幕内容|播放秒数) → midHash` 映射
2. **哈希还原**:彩虹表 + 位空间枚举逆向 CRC32,单次还原约 5ms,返回全部候选 UID
3. **碰撞过滤**:候选 UID 并发查询用户卡片接口,不存在的 UID 直接排除,剩余即为真实用户

## 安装

1. 下载/克隆本仓库
2. Chrome 打开 `chrome://extensions/`,开启右上角「开发者模式」
3. 「加载已解压的扩展程序」选择本目录
4. 打开任意B站视频页,悬停播放器右侧弹幕列表中的弹幕

## 使用

- 鼠标悬停弹幕列表行 → 显示发送者卡片
- 鼠标可移入卡片,点击 **查看空间** 打开用户主页,或 **复制UID**
- 多个 CRC 碰撞候选时,卡片堆叠展示,逐个自行判断

## 缓存(防风控)

反复调用弹幕/用户接口会触发B站风控(412),插件内置四层持久缓存(`chrome.storage`,刷新页面不丢):

| 缓存 | TTL | 说明 |
|---|---|---|
| 弹幕数据(seg) | 24h | key=cid,只保留最近 2 个视频 |
| 视频 cid | 永久 | 视频cid不会变 |
| 用户卡片(card) | 7d | key=uid |
| hash→UID 还原结果 | 永久 | 上限 5000 条 |

- 新发弹幕不在缓存快照中:悬停时自动**增量拉取**该弹幕时间所在分段(2 分钟节流),合并后回写缓存
- 触发风控后自动进入 **30 分钟冷却期**,期间零请求

## 缓存管理面板

点击浏览器工具栏插件图标,弹出缓存管理面板:

- 查看风控冷却状态(可手动清除)
- 查看缓存统计(hash 还原条数 / 用户卡片张数)
- 查看每个视频的弹幕缓存(条数 / 缓存时间 / 单独删除)
- **刷新当前视频弹幕**:绕过缓存与冷却,强制重拉(替代旧版 URL 标记方案)
- 清空全部缓存

## 已知限制

- **视频上飞过的滚动弹幕无法悬停**:新版 bpx 播放器的滚动弹幕为闭源 wasm/shadow DOM 渲染,DOM 中不存在单条弹幕元素(实测)。悬停仅支持右侧"弹幕列表"面板
- 部分弹幕被B站屏蔽(shadow-ban):面板可见但 seg.so 不下发,该类弹幕无法还原,无解
- CRC32 弱碰撞:还原结果非 100% 准确,极小概率匹配到碰撞用户,插件已标注
- 用户卡片接口需要登录态(cookie),未登录可能触发风控

## 目录结构

```
bili-dm-hover/
├── manifest.json     # MV3 配置
├── crc.js            # CRC32 逆向还原算法(彩虹表实现)
├── content.js        # seg.so 拉取/protobuf解码/悬停交互/卡片查询/缓存
├── popup.html/js     # 缓存管理面板(点击插件图标)
├── icon16/48/128.png # 插件图标
├── make_icons.py     # 图标生成脚本(Pillow)
└── test_crc.js       # 算法验证: node test_crc.js
```

## 免责声明

本项目仅用于学习研究 CRC32 校验的可逆性与B站前端数据结构,请勿用于骚扰、人肉或其他滥用场景。所有查询均基于B站公开接口与用户自己账号的登录态,插件不收集、不上传任何数据。

## 致谢

- [qianjiachun/bilibili-danmaku-tracker](https://github.com/qianjiachun/bilibili-danmaku-tracker) — 完整思路与 CRC32 还原算法来源
- [Y5neKO/bilibili-danmaku-tracker-python](https://github.com/Y5neKO/bilibili-danmaku-tracker-python) — Python 适配版(本项目作者参考的另一个实现)
- [Aruelius/crc32-crack](https://github.com/Aruelius/crc32-crack) — CRC32 逆向算法
