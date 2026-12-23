# arXiv ↔ Zotero Bridge

[English](README.md)

一个注重隐私的 Tampermonkey / 油猴脚本，用来连接 arXiv abstract 页面、Scholar Inbox digest 页面与本机 Zotero 文献库。

它首先回答一个最常见的问题：**这篇论文是否已经收藏到 Zotero？** 如果已经收藏，脚本会打开原有的本地 PDF attachment，从而保留 Zotero 中的高亮、批注和阅读位置。如果尚未收藏，也可以一键保存元数据并导入 PDF。

## 功能

- 自动识别 canonical arXiv ID，将 `v1`、`v2` 等版本视为同一篇论文。
- 按 arXiv ID、URL、DOI 查询本机 Zotero，并以精确标题作为 fallback。
- 将紧凑状态栏融入 arXiv 的 **Access Paper** 区域。
- 在 Scholar Inbox 的 **Digest** 页面，为 **Relevant Papers** 中每张卡片右侧的选项栏增加一个 Zotero 按钮。
- 通过 `zotero://open-pdf` 打开 Zotero 中原有的 PDF attachment。
- 从 arXiv 和 Scholar Inbox 新增的论文都会出现在**我的文库 → 未分类条目**中，即使当前选中了其他分类或群组文库。已有论文的分类保持不变。
- 保存标题、作者、摘要、日期、arXiv ID、URL 和 DOI。arXiv 学科分类会保存为标签。
- 文献已存在但缺少 PDF 时，将 PDF 附加到原 item，而不是创建重复父条目。
- 显示 PDF 下载大小和进度条。
- Zotero 未运行时可尝试唤起 Zotero。
- 不替换、不覆盖、不删除已有 PDF。
- 无 analytics、telemetry、远程数据库或第三方数据上传。

## 环境要求

- Windows 10 或更高版本
- 支持 Local API 写入的 Zotero（已在 Zotero 10 测试）
- Edge 或 Chrome 上的 Tampermonkey

请在 Zotero 中启用：

`设置 → 高级 → 允许本机其他应用与 Zotero 通信`

## 安装

### 从 GitHub 安装

打开 [arxiv-zotero-bridge.user.js](https://raw.githubusercontent.com/EricJin2002/arxiv-zotero-bridge/main/arxiv-zotero-bridge.user.js)，Tampermonkey 应自动显示安装页面。

### 手动安装

1. 打开 Tampermonkey 管理面板。
2. 新建用户脚本。
3. 用 `arxiv-zotero-bridge.user.js` 的内容替换编辑器内容。
4. 保存后打开任意 arXiv abstract 页面。

Tampermonkey 请求权限时，请允许访问 `127.0.0.1`、`localhost`、`arxiv.org` 和 `scholar-inbox.com`。

## 状态与操作

| 状态 | 含义 / 操作 |
| --- | --- |
| `✓ In Zotero` | 找到匹配文献和本地 PDF；点击 **Open in Zotero**。 |
| `✓ In Zotero · No PDF` | 文献存在但缺少本地 PDF；点击 **Download PDF**。 |
| `Not in Zotero` | 没有找到可靠匹配；点击 **Add to Zotero**。 |
| `Multiple Zotero matches` | 最佳匹配不唯一，为避免误操作不会自动选择。 |
| `Zotero local API disabled` | 需要在 Zotero 设置中启用本机通信。 |
| `Zotero connection unavailable` | 无法连接 Zotero；点击 **Start Zotero**。 |

第一次进行本地写入时，Zotero 可能显示授权窗口。请选择 **始终允许 / Always Allow**，因为导入 PDF 需要多个连续的本地写操作。

导入 8 MiB 及以上的 PDF 时，脚本会临时打开 Zotero 本机地址 `http://127.0.0.1:23119/connector/ping`（或 `localhost`）的后台标签页。请保留该标签页，传输结束后会自动关闭。这能避免大文件触发油猴的扩展消息大小限制。从旧版本更新后，如果油猴提示新增本机页面匹配权限，请允许脚本在这些本机页面运行。若中转标签页无法启动，会显示超时错误，可重新尝试。

## Scholar Inbox Digest 支持

在 `www.scholar-inbox.com/digest` 页面，脚本会监听 **Relevant Papers** 列表，并在每张卡片**右侧的垂直选项栏**里追加一个 Zotero 选项行。它克隆了 App 自身的菜单行样式（与 **Bookmark**、**arXiv**、**PDF** 等同一套布局）：左边是圆形 **Z** 图标，右边是状态文字。该行会在每张卡片渲染时于后台自动检查本机 Zotero，图标和文字都会按结果着色。

| 按钮状态 | 文字（图标颜色） | 点击操作 |
| --- | --- | --- |
| 检查中 | `Zotero…`（变淡） | 处理中，可忽略。 |
| 已在 Zotero · 有 PDF | `In Zotero`（绿） | 在 Zotero 中打开原有 PDF。 |
| 已在 Zotero · 无 PDF | `No PDF`（绿） | 将 PDF 下载到已有 item。 |
| 不在 Zotero | `Add`（红） | 把论文加入 Zotero（元数据 + 可能的 PDF）。 |
| 未知 | `Zotero`（中性色） | 点击检查 Zotero。 |

文字刻意保持简短以适配窄选项栏（完整描述通过 `aria-label` 暴露给屏幕阅读器）。

切换 digest 同样有效：脚本会跟踪头部日期按钮显示的 digest 日期，并用 App 自身使用的 `date`/`from`/`to` 参数重新拉取论文列表。每张卡片的 Zotero 状态以论文本身（标题 + URL）为键，因此点击 **Previous Digest** / **Next Digest** 时会重新检查发生变化的卡片，而保留同时出现在多个 digest 中的论文的状态。

行为说明：

- 带 arXiv ID 的论文与 arXiv 页面完全一致：canonical ID 匹配、完整 arXiv 元数据、arXiv PDF 导入。
- 非 arXiv 论文按 DOI、再按精确标题匹配；保存为 `journalArticle`（bioRxiv/medRxiv/ChemRxiv 保存为 `preprint`），并在论文有缓存时导入 Scholar Inbox 的缓存 PDF。
- digest 的论文元数据来自页面自身的同源 API 与卡片 DOM，脚本不会把你的 digest 数据发往任何别处。
- 按钮只出现在 digest 的 **Relevant Papers** 卡片上，不出现在 Trending 栏。

## 匹配策略

脚本采用保守匹配策略：

1. 精确 canonical arXiv ID
2. 精确 arXiv abstract/PDF URL
3. DOI
4. 精确规范化标题 fallback

如果多个候选项具有相同的最高得分，脚本不会擅自选择。

## 隐私与数据安全

- 大文件分块与写入凭证仅通过油猴私有存储传递，传输后清理，不放进中转页面的地址或内容中；上传禁止跟随重定向。

- Zotero 始终是元数据、附件、批注、标签和分类的 source of truth。
- 始终优先使用已有 attachment。
- 不覆盖、不替换、不删除 PDF。
- Zotero API 凭据只保存在 Tampermonkey 的脚本私有存储中。
- 如果 Zotero 返回的文件上传地址不是本机 loopback，脚本会终止导入。
- 不向 analytics 或第三方服务发送文库数据、PDF 或批注。

## 让 Zotero 在后台运行

Zotero 离线时脚本可以请求 `zotero://`，但浏览器可能要求用户点击后才能打开外部程序。最稳定的方法是让 Zotero 随 Windows 启动并保持最小化：

1. 按 `Win + R`，输入 `shell:startup`。
2. 添加指向 `C:\Program Files\Zotero\zotero.exe` 的快捷方式。
3. 在快捷方式属性中，将“运行方式”设置为“最小化”。

如需最小化到系统托盘，可以使用 [Minimize Zotero To Tray](https://github.com/B3000Kcn/minimize-zotero-to-tray)。

## 开发

项目刻意保持为一个无第三方依赖的 userscript 文件。主要模块包括 arXiv 解析、Zotero 查询与写入、PDF attachment 导入以及 UI 状态管理。

```powershell
node --check .\arxiv-zotero-bridge.user.js
node --test .\tests\pdf-upload.test.cjs
```

## 当前限制

- 本地写入与 PDF 缺失恢复目前面向 Zotero 10。
- 自动唤起 `zotero://` 会受到浏览器外部协议安全策略限制。
- 当前只处理个人文库，不处理 Zotero group library。

## 开源许可

[MIT](LICENSE)
