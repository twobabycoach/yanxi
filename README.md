# 研习 · Yanxi

把阅读和写作中留下的摘录做成间隔复习题，并从稿件找到证据和出处。适合需要回忆写作框架、论据边界和研究方法的读者。

Turn research notes into spaced reviews and trace evidence back to its sources. Yanxi 1.43.0 targets Obsidian 1.15.1 or later on desktop, iPhone and iPad. The interface is in Simplified Chinese.

## 安装与开始

社区目录审核通过后，可在 Obsidian 的「设置 → 第三方插件」搜索「Yanxi」并启用。也可以从 [GitHub Releases](https://github.com/twobabycoach/yanxi/releases) 下载 `main.js`、`manifest.json` 和 `styles.css`，放到笔记库的 `.obsidian/plugins/paste-for-research-bridge/`，再启用插件。

从笔记选中文字，用命令面板制作挖空卡，或留作科研复习。复习时在功能区打开「研习 · 打开复习台」，按当前笔记、来源或自定义范围开始一轮。短问答、挖空和科研判断都按 FSRS-7 排程。分享卡可选竖版或随内容，按需附上出处、页码或引文键，再复制图片或保存 PNG。

在稿件中选中一句话，右键点「从稿件找回证据」，从库中查询相关摘录。稿件上的「证据总览」可查看已用和待核证据，回到原段或打开出处。核对后可把摘录与出处插到段落旁边，由你自己修改正文。

## 在 iPhone 和 iPad 上使用

在 Mac 上先备份原插件目录，停用研习，再将新版的三个文件复制进原目录。只替换同名文件，保留 `data.json`、`review-state.json`、`review-state.json.bak` 和已有子目录。让笔记库和插件目录同步完成，在各设备的第三方插件设置中启用 Yanxi。若移动端使用独立的配置目录，请确认该目录也安装了新版，并检查复习记录是否同步。只同步 Markdown 会漏掉加工池和排程。

在命令面板运行「打开复习台」，选择范围后开始复习。先回忆再点按对照答案，按实际回忆情况评分。切到后台的时间不计入本轮限时。在同一次运行中关掉复习窗口，可以从复习台继续。设备重启后保留已保存的评分。

在笔记编辑模式中长按选中文字，运行「摘录到加工池」或「制作挖空卡」。也可以把这两条命令和「打开复习台」加入移动工具栏。窄屏下，点一条摘录进入详情，点「摘录列表」返回。iPad 上空间足够时，列表和详情并排显示，分屏时自动调整。在稿件中选中一句话，运行「从稿件找回证据」查证。

点「分享卡片」生成知识卡。系统支持分享图片时可调出分享菜单，其他情况下可尝试复制。点「存到库中」可直接把 PNG 保存到 `研习/分享卡/`。需要手柄时，请在移动端的研习设置中单独打开「手柄复习」。

换设备前请结束当前一轮，等记录同步完成后再开始下一轮，避免多台设备同时评分。移动端回到前台时会在没有未结束复习的情况下检查记录，也可运行「重新读取复习记录与手机收件」。发现作答历史分叉或文件不完整时会暂停更新。研习无法自动合并两份独立修改的进度。如果反复提示不一致，请先保留两端的记录和备份，核对同步版本后再继续。

### 跨设备冲突恢复

从同步目录分别复制各设备的 `review-state.json`，并找出分叉前各设备共有的一份快照。`review-state.json.bak` 和状态文件格式相同，若核实为共同快照也可使用。把副本放到同步目录之外，在研习源码目录运行以下命令。需要 Node.js 20 或更新版本。

```sh
node scripts/recover-reviews.cjs --base copies/before.json \
  --device Mac copies/mac.json --device iPhone copies/iphone.json \
  --device iPad copies/ipad.json
```

终端会显示 JSON 格式的冲突诊断和合并预览。核对后，可在同一条命令末尾加 `--out copies/yanxi-recovered.json` 生成一份独立恢复文件。该路径须是插件目录之外的新文件。同步与应用恢复文件需另行处理。

如果有可靠的时钟校准记录，可加 `--offset-ms iPhone 90000`。此例表示 iPhone 的时钟快了 90 秒。偏差值等于设备记录时间减去实际时间，慢 90 秒填 `-90000`。时钟校正仅用于合并同一卡片上分叉的评分。当两次独立作答校正后的时间相差不超过两分钟时，默认要求人工核对。可用 `--clock-tolerance-ms` 调整容差。退出码 `0` 表示预览或导出完成，`2` 表示有阻断项，`1` 表示命令、读取或输出失败。

快照缺少已有的卡片状态会阻止导出。要诊断未记入快照的 Markdown 卡片编辑或删除，请同时提供共同快照和每台设备各自对应的完整笔记副本。在以下参数中，各目录应覆盖同一笔记范围，内部路径相对于同一笔记库根目录。

```sh
--base-notes copies/before-notes --device-notes Mac copies/mac-notes \
  --device-notes iPhone copies/iphone-notes --device-notes iPad copies/ipad-notes
```

脚本从这些目录只读扫描 Markdown，跳过隐藏条目和符号链接。扫描结果只保留卡片编号、内容校验值和笔记相对路径。报告里的 `noteChanges` 会列出增删、修改和移动。没有并发作答的笔记卡删除可通过诊断，随恢复文件保留原有排程记录。恢复文件沿用原有状态格式，包含加工池等已有数据。只提供状态快照时，未登记的 Markdown 改动需要另外核对原笔记。

报告会列出各设备的快照校验值，以及受影响卡片的复习时间、到期时间和版本变化。同卡分叉重放会保留事件编号并重算排程。旧分叉快照应作为原始备份保存。若另行确认并采用恢复文件，后续比较应以恢复后的共同快照为起点。

## 可选联动

在 macOS 上，漫读可把文献摘录送进加工池，[研贴](https://github.com/twobabycoach/paste-for-research)可把网页和聊天摘录送入加工池。配对和摘录队列保存在笔记库内。移动端可以查看同步过来的摘录、笔记和网页来源，调用漫读或研贴回到原文需要 Mac。

在「研习设置 → 手机收件」点「准备收件夹」，让 iPhone 快捷指令把摘录文件存到同一笔记库的 `研习/手机收件箱`。桌面和移动端均可接收符合格式的摘录，入池后移入该目录的「已入池」。移动端在打开库、回到前台或收到新文件时检查收件夹。

## 数据和网络

卡片、排程和作答记录存于笔记库。笔记里的练习以 Markdown 代码块保存，加工池和复习状态保存在插件目录的 `review-state.json`，以及上一份备份 `review-state.json.bak`。已有手动安装用户可沿用同一插件目录升级，并备份自己的 `data.json` 和复习状态文件。

AI 协助默认关闭。内置检索和间隔复习可离线使用。本机 Ollama 仅用于桌面端，模型请求发往 `127.0.0.1` 的配置端口。移动端需单独选择云端 API。主动点按拟题、拟提示或证据分析时，当前操作涉及的文本会发送给所选服务商。内置服务商为 OpenAI、Anthropic、Google 和 DeepSeek，也可填写自定义 HTTPS 端点。移动端的自定义端点须允许跨域访问且不能重定向。密钥由 Obsidian 密钥链保存。查看模型和测试连接同样会访问所选端点。移动端停止等待后会丢弃迟到的结果，已经发出的请求仍可能由服务商处理。

macOS 联动会读取本机 Obsidian 的库注册信息，供漫读、研贴定位回程库。证据使用位置与回程请求分别写入本机的 `~/Library/Caches/local.wanderread.mac/` 和 `~/Library/Caches/app.socialsciencepaste.mac/`。从研习点按打开出处时，可以启动对应的本机应用或打开已记录的网页。桌面端保存 PNG 时由你选择目标位置。

## 构建

使用 Node.js 20 或更新版本运行 `npm ci` 和 `npm run build`。构建将 `src/` 封装为仓库根目录的 `main.js`。运行 `npm test` 可检查接收、排程、证据与卡片导出。发行时将 `main.js`、`manifest.json`、`styles.css` 作为 GitHub Release 附件上传，标签与 `manifest.json` 的版本一致。

## 许可

研习源码按 [Mozilla Public License 2.0](LICENSE) 发布。内置 ts-fsrs 6.0.1（MIT）和 srs-kit 1.0.1（BSD 3-Clause）的许可证与来源随 [vendor 目录](src/vendor) 提供。
