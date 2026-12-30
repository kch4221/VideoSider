# VideoSider

面向 **Bilibili** 与 **YouTube** 的 Chrome 侧边栏 AI 视频总结、交互式字幕与多轮对话助手，支持 **Magpie 本地网关**、自定义多厂商 API Key，以及基于 Apple Silicon **mlx-whisper** 与 **云端 STT API** 的本地 Companion 语音转文字兜底服务。

---

## 核心特性

- **Chrome 原生 Side Panel + 页面快捷浮窗**
  - 点击浏览器工具栏图标即可打开原生侧边栏（`chrome.sidePanel`），并在 Bilibili / YouTube 视频页右侧注入隔离样式的快捷呼出浮窗。
  - 自动识别 YouTube（`/watch`、`/shorts`、`youtu.be`）与 Bilibili（`BV`、`av`、多 P `?p=N`、番剧）视频切换及 Chrome 标签页切换。
- **视频总结（流式输出 + 可点击时间戳）**
  - 内置三种中文总结模板：**精简总结**、**详细章节大纲**、**核心观点与金句**。
  - 总结与对话中的 `[MM:SS]` / `[HH:MM:SS]` 时间戳均可直接点击，平滑跳转至视频对应时间点。
- **视频内容 AI 对话**
  - 基于当前视频元数据与带时间戳字幕上下文进行流式多轮问答，长视频自动按时间轴压缩采样以保护上下文窗口。
  - 按视频独立缓存字幕、总结与对话记录（存储在 `chrome.storage.local`）。
- **交互式字幕 + 双轨字幕获取策略**
  - **Tier 1（平台直取）**：自动提取 YouTube 官方/自动字幕（支持多语言轨道切换），以及 Bilibili WBI 签名 `/x/player/wbi/v2` CC / AI 字幕（复用浏览器登录态）。
  - **Tier 2（STT 语音转文字兜底）**：当视频无平台字幕或需要重新识别时，一键调用本地 Companion 服务，支持 **Apple Silicon `mlx-whisper` 离线加速** 与 **云端 STT API**（内置火山方舟豆包、OpenAI、Groq、SiliconFlow 预设，自动分片 >20MB 音频并修正时间戳偏移）。
- **多模型后端**
  - **Magpie 本地网关**（默认预设 `http://127.0.0.1:3425`，本机免密钥直连，支持一键拉取模型列表）。
  - **OpenAI 兼容接口**（OpenAI、DeepSeek、OpenRouter、SiliconFlow 等）、**Anthropic 原生**（`/v1/messages`）、**Google Gemini 原生**（`streamGenerateContent?alt=sse`）。
- **可拖拽 Live2D AI 陪看伴侣 & 豆包 TTS（口型同步 + 智能闪避）**
  - 点击卡片头部 **「陪看」** 按钮即可召唤透明背景、可自由拖拽并记忆位置的 Live2D 星光猫娘（内置 8 种表情、12 组弹簧物理、自动眨眼、视线跟随与摸头星芒粒子互动）。
  - **Bilibili** 自动抓取高能/刷屏弹幕（`comment.bilibili.com/{cid}.xml`）与高赞热评；**YouTube** 基于字幕亮点生成陪看反应；每个视频仅调用一次 LLM 生成吐槽脚本并滚动预生成后续 2–3 句 TTS 语音。
  - 集成火山方舟 **豆包 TTS (`doubao-seed-tts-2.0`)**，默认音色为 **小何 2.0 (`zh_female_xiaohe_uranus_bigtts`)**，同时内置 8 个实测可用音色与自定义 Speaker ID 输入，支持 **智能闪避（说话时平滑压低视频音量至 25% 并自动恢复）**、实时 RMS 口型同步与 Companion 磁盘缓存。

---

## 目录结构

```text
video-sider/
├── extension/              # Chrome Manifest V3 扩展 (Vite + React + TypeScript + Tailwind)
│   ├── manifest.json
│   ├── src/
│   │   ├── background/     # MV3 Service Worker (Side Panel、平台字幕提取、LLM/Companion 代理)
│   │   ├── content/        # 视频页检测、SPA 路由监听、播放器跳转、Shadow DOM 浮窗按钮
│   │   ├── sidepanel/      # 侧边栏 React UI (总结 / AI 对话 / 字幕 / 设置)
│   │   └── shared/         # 类型、MD5/WBI 签名、字幕解析、LLM SSE 流式解析、提示词
│   └── dist/               # 构建产物（直接加载到 Chrome）
├── companion/              # Python FastAPI 本地 STT Companion 服务 (uv 管理)
│   ├── pyproject.toml
│   ├── src/videosider_companion/
│   └── tests/
└── scripts/
    ├── build-extension.sh  # 一键构建 Chrome 扩展
    └── start-companion.sh  # 一键启动本地 STT Companion (默认 127.0.0.1:18425)
```

---

## 快速开始

### 1. 构建并加载 Chrome 扩展

```bash
./scripts/build-extension.sh
```

随后在 Google Chrome 中加载扩展：
1. 打开 `chrome://extensions/`
2. 开启右上角 **开发者模式（Developer mode）**
3. 点击 **加载已解压的扩展程序（Load unpacked）**
4. 选择目录：`<repo>/extension/dist`（即本仓库下的 `extension/dist`）
5. 建议在工具栏固定 VideoSider 图标，打开任意 Bilibili 或 YouTube 视频页面点击即可使用。

### 2. 配置大模型（Magpie 或自定义 API Key）

打开 VideoSider 侧边栏右上角 **设置 → 大模型配置**：

- **方式 A：Magpie 本地网关（推荐默认）**
  - 默认地址 `http://127.0.0.1:3425`，本机运行 Magpie 时默认免密钥直连。
  - 点击 **「测试连接并拉取模型列表」**，从列表中选择任意模型即可（如 `mirabobio/deepseek/deepseek-flash`）。
  - 如果你的 Magpie 启用了共享网关鉴权，请运行 `magpie gateway-key add videosider` 生成密钥并填入设置。
- **方式 B：自定义 API Key**
  - 可切换至内置的 **OpenAI 兼容接口**、**Anthropic Claude**、**Google Gemini**，或点击 **「添加配置」** 新增自定义提供商。

### 3. 启动本地 STT Companion（用于无字幕视频的语音转文字）

首次使用请安装 Python 依赖（要求已安装 `uv` 与 `ffmpeg`）：

```bash
cd companion && uv sync --extra dev
```

一键启动 Companion 服务（默认监听 `http://127.0.0.1:18425`）：

```bash
./scripts/start-companion.sh
```

在扩展 **设置 → 语音转文字** 中点击 **「检测状态」**，确认 `yt-dlp`、`ffmpeg`、`mlx-whisper` 均为绿色就绪状态：
- **本地 `mlx-whisper`**：Apple Silicon Mac 上免费离线运行，默认模型 `mlx-community/whisper-large-v3-turbo`（首次运行会自动从 HuggingFace 下载模型权重）。
- **云端 STT API**：支持一键填入 **火山方舟 (豆包)**（自动走 Agent Plan 原生 OpenSpeech SAUC WebSocket 协议调用 `doubao-seed-asr-2.0`，精确输出分句时间戳）、**OpenAI**、**Groq**、**SiliconFlow** 预设并填入自己的 API Key。

---

## 开发与测试

```bash
# 扩展单元测试 (Vitest)
cd extension && npm test

# Companion 单元测试 (pytest)
cd companion && uv run pytest
```

---

## 常见问题排查

1. **点击页面右侧 VideoSider 浮窗按钮没有直接打开侧边栏？**
   - Chrome 对 `chrome.sidePanel.open()` 要求严格的用户手势上下文。部分情况下浮窗点击会被 Chrome 拦截，此时页面会自动弹出轻提示，点击浏览器右上角工具栏中的 VideoSider 图标即可打开。
2. **Bilibili 视频提示未获取到字幕？**
   - B站对未登录游客隐藏了大部分 AI 字幕与 CC 字幕，请先在当前浏览器中登录 B站账号后刷新重试；若该视频本身无字幕，直接点击 **「使用语音转文字 (STT) 重新提取」** 即可。
3. **Companion 本地转写需要下载会员/年龄限制视频音频？**
   - 可在 **设置 → 语音转文字 → yt-dlp 浏览器 Cookies** 中选择 `Chrome`，Companion 会自动复用浏览器登录态提取音频。

---

## 版权与致谢

- `extension/public/live2d/gemini-neko/` 中的 Live2D 陪看伴侣角色与分层渲染素材源自开源项目 **`iswhater/gemini-neko-live2d`**（原画作者：**ZipZipPipe**），遵循 **CC BY-NC-SA 4.0**（署名-非商业性使用-相同方式共享 4.0 国际许可协议），仅限个人非商业使用；详见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。
- 贴图资源已本地优化为透明 RGBA WebP（约 `1.10 MB`），随扩展打包于 `extension/public/live2d/gemini-neko/`。
- `extension/public/wallpapers/` 内置两张原创卡通小动物水彩默认护眼壁纸（`eyecare-green-default.jpg`、`eyecare-cream-default.jpg`）；如需在本地替换为自定义壁纸，只需放入已加入 `.gitignore` 的 `eyecare-green.jpg` / `eyecare-cream.jpg` 并重新执行 `./scripts/build-extension.sh` 即可自动优先覆盖，构建时会自动匹配对应天空底色。若删除全部壁纸文件，扩展仍可零报错构建并自动隐藏插画选项、平滑回退至内置纯色护眼主题（`green-solid` / `cream-solid`）。
