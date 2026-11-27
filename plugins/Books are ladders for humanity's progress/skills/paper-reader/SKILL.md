---
name: paper-reader
description: 启动 Books are ladders for humanity's progress 阅读器并自动导入用户指定的本地 PDF，用于带出处的全文解析、划线笔记、AI 问答、全文翻译和 Markdown 导出。用户要求用精读技能阅读某份 PDF，或打开阅读器、继续阅读时使用。
---

# Books are ladders for humanity's progress

1. 找到此 `SKILL.md` 同目录的 `scripts/open.mjs`。如果当前 Codex 项目就是阅读器的源码项目，优先使用项目内 `plugins/Books are ladders for humanity's progress/skills/paper-reader/scripts/open.mjs`，以便继续使用该项目已有的文献库。
2. 用户指定 PDF 时，先把它解析成唯一的本地文件路径，再运行 `node "<open.mjs 的绝对路径>" "<PDF 文件的绝对路径>"`。文件名有重名且无法判断时，询问用户。只需打开文献库时，运行同一个脚本并省略 PDF 路径。脚本会安装缺少的依赖、启动或复用阅读器，并通过本地 API 导入指定 PDF。首次安装可能需要联网。遇到环境权限限制时，通过 Codex 的权限流程重试同一个命令。
3. 等脚本返回 JSON，再打开其中的 `url`。能使用 Codex 内置浏览器时，复用当前对话的阅读器标签页。其他环境提供可点击的本地地址，供用户用普通浏览器打开。

若返回 `paper.analysisStatus` 为 `generating`，说明 PDF 已导入，解析正在后台生成，完成后可在文献库中打开。若返回 `failed`，说明 PDF 已保存，可在文献库中重试解析。解析、翻译和 AI 问答使用这台电脑已登录的 Codex CLI。运行环境需要 Node.js 22.13 或更新版本。
