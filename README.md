# 研习 · Yanxi

把阅读和写作中留下的摘录做成间隔复习题，并从稿件找到证据和出处。适合需要回忆写作框架、论据边界和研究方法的读者。

Turn research notes into spaced reviews and trace evidence back to its sources. The interface is in Simplified Chinese. Yanxi runs in Obsidian Desktop 1.15.1 or later.

## 安装与开始

社区目录审核通过后，可在 Obsidian 的「设置 → 第三方插件」搜索「Yanxi」并启用。也可以从 [GitHub Releases](https://github.com/twobabycoach/yanxi/releases) 下载 `main.js`、`manifest.json` 和 `styles.css`，放到笔记库的 `.obsidian/plugins/paste-for-research-bridge/`，再启用插件。

从笔记选中文字，用命令面板制作挖空卡，或留作科研复习。复习时在功能区打开「研习 · 打开复习台」，按当前笔记、来源或自定义范围开始一轮。短问答、挖空和科研判断都按 FSRS-7 排程。分享卡可选竖版或随内容，按需附上出处、页码或引文键，再复制图片或保存 PNG。

在稿件中选中一句话，右键点「从稿件找回证据」，从库中查询相关摘录。稿件上的「证据总览」可查看已用和待核证据，回到原段或打开出处。核对后可把摘录与出处插到段落旁边，由你自己修改正文。

## 可选联动

在 macOS 上，漫读可把文献摘录送进加工池，[研贴](https://github.com/twobabycoach/paste-for-research)可把网页和聊天摘录送入加工池。配对和摘录队列保存在笔记库内。从「研习设置 → 手机收件」创建收件夹后，iPhone 快捷指令可把摘录文件存到同一笔记库的 `研习/手机收件箱`。系统同步文件后，桌面研习会接收符合格式的摘录并归档。

## 数据和网络

卡片、排程和作答记录存于笔记库。笔记里的练习以 Markdown 代码块保存，加工池和复习状态保存在插件目录的 `review-state.json`，以及上一份备份 `review-state.json.bak`。已有手动安装用户可沿用同一插件目录升级，并备份自己的 `data.json` 和复习状态文件。

AI 协助默认关闭。内置检索和间隔复习可离线使用。选择本机 Ollama 后，模型请求发往 `127.0.0.1` 的配置端口。选择云端 API 后，主动点按拟题、拟提示或证据分析时，当前操作涉及的文本会发送给所选服务商。内置服务商为 OpenAI、Anthropic、Google 和 DeepSeek，也可填写自定义 HTTPS 端点。密钥由 Obsidian 密钥链保存。查看模型和测试连接同样会访问所选端点。

macOS 联动会读取本机 Obsidian 的库注册信息，供漫读、研贴定位回程库。证据使用位置与回程请求分别写入本机的 `~/Library/Caches/local.wanderread.mac/` 和 `~/Library/Caches/app.socialsciencepaste.mac/`。从研习点按打开出处时，可以启动对应的本机应用或打开已记录的网页。保存 PNG 时由你选择目标位置。

## 构建

使用 Node.js 20 或更新版本运行 `npm ci` 和 `npm run build`。构建将 `src/` 封装为仓库根目录的 `main.js`。运行 `npm test` 可检查接收、排程、证据与卡片导出。发行时将 `main.js`、`manifest.json`、`styles.css` 作为 GitHub Release 附件上传，标签与 `manifest.json` 的版本一致。

## 许可

研习源码按 [Mozilla Public License 2.0](LICENSE) 发布。内置 ts-fsrs 6.0.1（MIT）和 srs-kit 1.0.1（BSD 3-Clause）的许可证与来源随 [vendor 目录](src/vendor) 提供。
