# 评测数据集设计工作室（Benchmark Studio）

面向 AI 产品经理的本地工作台：业务定义 → 场景池 → 评测题目 → 数据集导出 → 可选多模型评测。

## 快速开始

```bash
cd benchmark-studio
cp .env.example .env   # 填入基座模型 API（可选，未配置则自动 fallback）
node server.js
```

浏览器打开：`http://localhost:8790`（默认端口 **8790**，与 model-eval-lab 的 8787 错开）

## 配置（.env）

```env
BASE_LLM_PROVIDER=DeepSeek
BASE_LLM_MODEL=deepseek-chat
BASE_LLM_BASE_URL=https://api.deepseek.com/v1
BASE_LLM_API_KEY=sk-xxxx
PORT=8790
```

可选候选模型（页面未填 API 时使用）：

```env
CANDIDATE_LLM_BASE_URL=https://api.example.com/v1
CANDIDATE_LLM_API_KEY=sk-xxxx
CANDIDATE_LLM_MODELS=model-a,model-b
```

`BASE_LLM_*` 为占位符时，系统判定为 **OFFLINE**，场景/补全/裁判走本地 fallback。

## 后端 API

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/base-model/info` | 基座状态与最近调用诊断 |
| POST | `/api/scenes/generate` | `{ domain, goal, sceneCount, style, baseModelDesc? }` → `{ scenes, _meta }` |
| POST | `/api/cases/suggest` | `{ scene, questionType, difficulty, dimension, domain?, goal? }` → `{ question, context, answer, _meta }` |
| POST | `/api/projects/save` | 完整项目 JSON → `projects/project-*.json` + `latest.json` |
| GET | `/api/projects/latest` | 读取最近一次服务端保存 |
| POST | `/api/eval/run` | `{ mode: "mock"\|"api", dataset, models, apiBase?, apiKey? }` → `{ eval, _meta }` |
| POST | `/api/records/save` | `{ type: "dataset"\|"eval", content, ... }` → `records/*.md` |

评测默认最多抽样 **12** 题（`EVAL_MAX_CASES` 环境变量可改），避免单次请求过长。

## 目录结构

```
benchmark-studio/
├── index.html
├── app.js
├── styles.css
├── server.js
├── studio-utils.js
├── .env.example
├── projects/     # 运行时 JSON（gitignore）
└── records/      # 运行时 Markdown（gitignore）
```

## 与 model-eval-lab 的关系

- **benchmark-studio**：固定 7 维度 + 特训题/错题集/标准题，产出评测**数据集**。
- **model-eval-lab**：蓝图/SOP/脏任务/自定义指标，完整**考场 + 跑分**流水线。

两者可并行运行在不同端口。
