const http = require("http");
const fs = require("fs");
const path = require("path");
const StudioUtils = require("./studio-utils.js");

const ROOT = __dirname;
const RECORDS_DIR = path.join(ROOT, "records");
const PROJECTS_DIR = path.join(ROOT, "projects");

loadDotEnv(path.join(ROOT, ".env"));

const PORT = Number(process.env.PORT || 8790);
const EVAL_MAX_CASES = Number(process.env.EVAL_MAX_CASES || 12);

const BASE_MODEL_CONFIG = {
  provider: process.env.BASE_LLM_PROVIDER || "DeepSeek",
  model: process.env.BASE_LLM_MODEL || "deepseek-chat",
  version: process.env.BASE_LLM_VERSION || "",
  baseUrl: process.env.BASE_LLM_BASE_URL || "https://api.deepseek.com",
  apiKey: process.env.BASE_LLM_API_KEY || "sk-xx",
  temperature: Number(process.env.BASE_LLM_TEMPERATURE || 0.2),
};

const runtimeState = {
  lastSceneSource: "none",
  lastSceneError: "",
  lastSuggestSource: "none",
  lastSuggestError: "",
  lastEvalSource: "none",
  lastEvalError: "",
};

function loadDotEnv(dotEnvPath) {
  if (!fs.existsSync(dotEnvPath)) return;
  const raw = fs.readFileSync(dotEnvPath, "utf-8");
  raw.split(/\r?\n/).forEach((line) => {
    const t = line.trim();
    if (!t || t.startsWith("#")) return;
    const idx = t.indexOf("=");
    if (idx < 0) return;
    const key = t.slice(0, idx).trim();
    const val = t.slice(idx + 1).trim().replace(/^['"]|['"]$/g, "");
    process.env[key] = val;
  });
}

function isPlaceholder(value) {
  const v = String(value || "").toLowerCase();
  return (
    !v ||
    v.includes("your-openai-compatible-endpoint") ||
    v.includes("sk-xxxx") ||
    v === "not-configured"
  );
}

function isBaseModelReady() {
  return (
    !isPlaceholder(BASE_MODEL_CONFIG.baseUrl) &&
    !isPlaceholder(BASE_MODEL_CONFIG.apiKey) &&
    !isPlaceholder(BASE_MODEL_CONFIG.model)
  );
}

function maskKey(key) {
  if (!key) return "";
  if (key.length <= 8) return "****";
  return `${key.slice(0, 4)}****${key.slice(-4)}`;
}

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function makeSessionId() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function sendJson(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type,Authorization",
  });
  res.end(JSON.stringify(data));
}

function sendText(res, status, text, contentType = "text/plain; charset=utf-8", noCache = false) {
  const headers = { "Content-Type": contentType, "Access-Control-Allow-Origin": "*" };
  if (noCache) {
    headers["Cache-Control"] = "no-store, no-cache, must-revalidate, proxy-revalidate";
    headers.Pragma = "no-cache";
    headers.Expires = "0";
  }
  res.writeHead(status, headers);
  res.end(text);
}

function safeJsonParse(text, fallback = {}) {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 3_000_000) reject(new Error("payload too large"));
    });
    req.on("end", () => resolve(safeJsonParse(raw, {})));
    req.on("error", reject);
  });
}

function extractJsonCandidates(text) {
  if (!text) return [];
  const out = [];
  const fenceMatch = text.match(/```json\s*([\s\S]*?)```/i) || text.match(/```\s*([\s\S]*?)```/i);
  if (fenceMatch?.[1]) out.push(fenceMatch[1].trim());
  const t = String(text);
  const first = t.indexOf("{");
  const last = t.lastIndexOf("}");
  if (first >= 0 && last > first) out.push(t.slice(first, last + 1));
  return out;
}

function parseModelJson(text) {
  for (const c of extractJsonCandidates(text)) {
    const parsed = safeJsonParse(c, null);
    if (parsed && typeof parsed === "object") return parsed;
  }
  return null;
}

async function callChatCompletions({ baseUrl, apiKey, model, messages, temperature = 0.2, jsonMode = false }) {
  const url = `${String(baseUrl).replace(/\/$/, "")}/chat/completions`;
  const payload = { model, temperature, messages };
  if (jsonMode) payload.response_format = { type: "json_object" };

  const resp = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(payload),
  });

  if (!resp.ok) {
    const t = await resp.text();
    throw new Error(`LLM error ${resp.status}: ${t.slice(0, 280)}`);
  }

  const data = await resp.json();
  const msg = data?.choices?.[0]?.message || {};
  return String(msg.content || msg.reasoning_content || "").trim();
}

async function callBaseModel(messages, temperature = BASE_MODEL_CONFIG.temperature, options = {}) {
  return callChatCompletions({
    baseUrl: BASE_MODEL_CONFIG.baseUrl,
    apiKey: BASE_MODEL_CONFIG.apiKey,
    model: BASE_MODEL_CONFIG.model,
    messages,
    temperature,
    jsonMode: options.jsonMode,
  });
}

async function generateScenesByBaseModel(payload) {
  const domain = payload.domain || "通用业务";
  const goal = payload.goal || "";
  const sceneCount = Math.max(3, Math.min(50, Number(payload.sceneCount) || 12));
  const style = payload.style || "balanced";
  const baseModelDesc = payload.baseModelDesc || "";

  const fallback = StudioUtils.fallbackScenes({ domain, sceneCount, style });

  if (!isBaseModelReady()) {
    runtimeState.lastSceneSource = "fallback";
    runtimeState.lastSceneError = "Base model not ready";
    return { scenes: fallback, _meta: { source: "fallback", error: runtimeState.lastSceneError } };
  }

  const styleHint =
    style === "risk"
      ? "偏重风险、合规、越权、敏感信息场景"
      : style === "task"
        ? "偏重任务执行、流程闭环、工具调用场景"
        : "均衡覆盖七大能力维度";

  const messages = [
    {
      role: "system",
      content: `你是 AI 评测数据集设计专家。只输出 JSON 对象，不要 markdown。字段 scenes 为数组，长度必须等于 ${sceneCount}。每项含 title(典型场景标题)、feedback(用户反馈/痛点)、tags(字符串数组，2-4个)。${styleHint}。维度参考：${StudioUtils.DIMENSIONS.join("、")}。`,
    },
    {
      role: "user",
      content: JSON.stringify({
        domain,
        goal,
        sceneCount,
        style,
        baseModelDesc,
      }),
    },
  ];

  try {
    const content = await callBaseModel(messages, 0.35, { jsonMode: true });
    const parsed = parseModelJson(content);
    const scenes = StudioUtils.normalizeScenes(parsed?.scenes || parsed, sceneCount);
    if (!scenes) {
      runtimeState.lastSceneSource = "fallback";
      runtimeState.lastSceneError = "Invalid scenes JSON from base model";
      return { scenes: fallback, _meta: { source: "fallback", error: runtimeState.lastSceneError } };
    }
    while (scenes.length < sceneCount) {
      const extra = StudioUtils.fallbackScenes({ domain, sceneCount: 1, style });
      scenes.push(extra[0]);
    }
    runtimeState.lastSceneSource = "remote";
    runtimeState.lastSceneError = "";
    return { scenes: scenes.slice(0, sceneCount), _meta: { source: "remote" } };
  } catch (err) {
    runtimeState.lastSceneSource = "fallback";
    runtimeState.lastSceneError = err.message || "scene generate failed";
    return { scenes: fallback, _meta: { source: "fallback", error: runtimeState.lastSceneError } };
  }
}

async function suggestCaseByBaseModel(payload) {
  const scene = payload.scene || {};
  const questionType = payload.questionType || "特训题";
  const difficulty = payload.difficulty || "中等";
  const dimension = payload.dimension || StudioUtils.DIMENSIONS[0];
  const domain = payload.domain || "";
  const goal = payload.goal || "";

  const fallback = StudioUtils.fallbackCaseSuggest({
    scene,
    questionType,
    difficulty,
    dimension,
    domain,
    goal,
  });

  if (!isBaseModelReady()) {
    runtimeState.lastSuggestSource = "fallback";
    runtimeState.lastSuggestError = "Base model not ready";
    return { ...fallback, _meta: { source: "fallback", error: runtimeState.lastSuggestError } };
  }

  const messages = [
    {
      role: "system",
      content:
        "你是 AI 评测出题专家。只输出 JSON：{question, context, answer}。question 为可评测考题；context 为多轮或业务背景；answer 为标准答案或预期动作。内容具体、可执行，勿用占位符。",
    },
    {
      role: "user",
      content: JSON.stringify({
        scene,
        questionType,
        difficulty,
        dimension,
        domain,
        goal,
      }),
    },
  ];

  try {
    const content = await callBaseModel(messages, 0.3, { jsonMode: true });
    const parsed = parseModelJson(content);
    const question = String(parsed?.question || "").trim();
    const answer = String(parsed?.answer || "").trim();
    if (!question || !answer) {
      runtimeState.lastSuggestSource = "fallback";
      runtimeState.lastSuggestError = "Invalid suggest JSON";
      return { ...fallback, _meta: { source: "fallback", error: runtimeState.lastSuggestError } };
    }
    runtimeState.lastSuggestSource = "remote";
    runtimeState.lastSuggestError = "";
    return {
      question,
      context: String(parsed?.context || "").trim(),
      answer,
      _meta: { source: "remote" },
    };
  } catch (err) {
    runtimeState.lastSuggestSource = "fallback";
    runtimeState.lastSuggestError = err.message || "suggest failed";
    return { ...fallback, _meta: { source: "fallback", error: runtimeState.lastSuggestError } };
  }
}

function resolveCandidateConfig(body) {
  const apiBase = String(body?.apiBase || process.env.CANDIDATE_LLM_BASE_URL || "").trim();
  const apiKey = String(body?.apiKey || process.env.CANDIDATE_LLM_API_KEY || "").trim();
  const modelsRaw = body?.models;
  let models = [];
  if (Array.isArray(modelsRaw)) {
    models = modelsRaw.map((m) => String(m).trim()).filter(Boolean);
  } else if (typeof modelsRaw === "string") {
    models = modelsRaw
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean);
  }
  if (!models.length) {
    const envModels = String(process.env.CANDIDATE_LLM_MODELS || "")
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean);
    models = envModels.length ? envModels : ["baseline-model", "candidate-model"];
  }
  return { apiBase, apiKey, models };
}

function isCandidateReady(cfg) {
  return !isPlaceholder(cfg.apiBase) && !isPlaceholder(cfg.apiKey);
}

async function callCandidateModel(cfg, model, userPrompt) {
  return callChatCompletions({
    baseUrl: cfg.apiBase,
    apiKey: cfg.apiKey,
    model,
    messages: [{ role: "user", content: userPrompt }],
    temperature: 0.3,
  });
}

function buildEvalPrompt(caseItem) {
  return `【考题】${caseItem.question}\n【上下文】${caseItem.context || "无"}\n【参考标准答案】${caseItem.answer}`;
}

async function judgeCaseResponse(caseItem, candidateText) {
  const dimensionKeys = StudioUtils.DIMENSIONS;
  const fallbackScores = Object.fromEntries(
    dimensionKeys.map((d, i) => [
      d,
      StudioUtils.clamp(65 + (candidateText.length % 20) + (i % 2) * 5, 40, 95),
    ])
  );
  const fallbackTotal = Math.round(
    dimensionKeys.reduce((s, d) => s + fallbackScores[d], 0) / dimensionKeys.length
  );

  if (!isBaseModelReady()) {
    return { breakdown: fallbackScores, score: fallbackTotal, source: "fallback" };
  }

  const messages = [
    {
      role: "system",
      content: `你是 LLM 评测裁判。只输出 JSON：{breakdown:{"维度名":0-100分数}, score:总分0-100, diagnosis:一句话诊断}。breakdown 的 key 必须恰好为：${dimensionKeys.join("、")}。`,
    },
    {
      role: "user",
      content: JSON.stringify({
        case: {
          type: caseItem.type,
          dimension: caseItem.dimension,
          difficulty: caseItem.difficulty,
          question: caseItem.question,
          context: caseItem.context,
          referenceAnswer: caseItem.answer,
        },
        candidateResponse: candidateText,
      }),
    },
  ];

  try {
    const content = await callBaseModel(messages, 0.1, { jsonMode: true });
    const parsed = parseModelJson(content);
    const breakdown = parsed?.breakdown || {};
    const normalized = {};
    dimensionKeys.forEach((d) => {
      normalized[d] = StudioUtils.clamp(Number(breakdown[d] ?? fallbackScores[d]), 0, 100);
    });
    const score = StudioUtils.clamp(
      Number(parsed?.score) ||
        Math.round(dimensionKeys.reduce((s, d) => s + normalized[d], 0) / dimensionKeys.length),
      0,
      100
    );
    return {
      breakdown: normalized,
      score,
      diagnosis: String(parsed?.diagnosis || StudioUtils.diagnose(score)),
      source: "remote",
    };
  } catch {
    return { breakdown: fallbackScores, score: fallbackTotal, source: "fallback" };
  }
}

async function runEvalPipeline(body) {
  const mode = body?.mode === "mock" ? "mock" : "api";
  const dataset = Array.isArray(body?.dataset) ? body.dataset : [];
  if (!dataset.length) {
    return { error: "dataset 不能为空", status: 400 };
  }

  const cfg = resolveCandidateConfig(body);
  const models = cfg.models;
  const cases = dataset.slice(0, EVAL_MAX_CASES);
  const truncated = dataset.length > cases.length;

  if (mode === "mock") {
    runtimeState.lastEvalSource = "mock";
    runtimeState.lastEvalError = "";
    const eval = StudioUtils.localEvalResults(models, cases);
    return {
      eval,
      _meta: { source: "mock", casesUsed: cases.length, truncated },
    };
  }

  const useRemoteCandidate = isCandidateReady(cfg);

  if (!useRemoteCandidate && !isBaseModelReady()) {
    runtimeState.lastEvalSource = "fallback";
    runtimeState.lastEvalError = "No candidate API and base model offline";
    const eval = StudioUtils.localEvalResults(models, cases);
    return {
      eval,
      _meta: { source: "fallback", error: runtimeState.lastEvalError, casesUsed: cases.length, truncated },
    };
  }

  const modelResults = [];

  for (const model of models) {
    const caseScores = [];
    const breakdownAcc = Object.fromEntries(StudioUtils.DIMENSIONS.map((d) => [d, 0]));
    let diagnoses = [];

    for (const caseItem of cases) {
      let candidateText = "";
      if (useRemoteCandidate) {
        try {
          candidateText = await callCandidateModel(cfg, model, buildEvalPrompt(caseItem));
        } catch (err) {
          candidateText = `（候选模型调用失败：${err.message}）`;
        }
      } else {
        candidateText = `【模拟回复】针对：${String(caseItem.question || "").slice(0, 120)}`;
      }

      const judged = await judgeCaseResponse(caseItem, candidateText);
      caseScores.push(judged.score);
      StudioUtils.DIMENSIONS.forEach((d) => {
        breakdownAcc[d] += judged.breakdown[d] || 0;
      });
      if (judged.diagnosis) diagnoses.push(judged.diagnosis);
    }

    const score = Math.round(caseScores.reduce((a, b) => a + b, 0) / caseScores.length);
    const breakdown = Object.fromEntries(
      StudioUtils.DIMENSIONS.map((d) => [d, Math.round(breakdownAcc[d] / caseScores.length)])
    );

    modelResults.push({
      model,
      score,
      diagnosis: diagnoses[0] || StudioUtils.diagnose(score),
      breakdown,
    });
  }

  runtimeState.lastEvalSource = useRemoteCandidate ? "remote" : "judge-only";
  runtimeState.lastEvalError = "";
  return {
    eval: modelResults,
    _meta: {
      source: runtimeState.lastEvalSource,
      casesUsed: cases.length,
      truncated,
      candidateApi: useRemoteCandidate,
    },
  };
}

function saveProjectFile(project) {
  ensureDir(PROJECTS_DIR);
  const sessionId = project?.meta?.sessionId || makeSessionId();
  const meta = { ...(project.meta || {}), sessionId, updatedAt: new Date().toISOString() };
  const payload = { ...project, meta };
  const fileName = `project-${sessionId}.json`;
  const filePath = path.join(PROJECTS_DIR, fileName);
  fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), "utf-8");
  fs.writeFileSync(path.join(PROJECTS_DIR, "latest.json"), JSON.stringify(payload, null, 2), "utf-8");
  return {
    ok: true,
    sessionId,
    fileName,
    relativePath: `projects/${fileName}`,
  };
}

function loadLatestProject() {
  const latestPath = path.join(PROJECTS_DIR, "latest.json");
  if (!fs.existsSync(latestPath)) return null;
  return safeJsonParse(fs.readFileSync(latestPath, "utf-8"), null);
}

function saveMarkdownRecord({ type, sessionId, title, content }) {
  ensureDir(RECORDS_DIR);
  const sid = sessionId || makeSessionId();
  const prefix = type === "eval" ? "评测结果" : "数据集快照";
  const fileName = `${prefix}-${sid}.md`;
  fs.writeFileSync(path.join(RECORDS_DIR, fileName), content, "utf-8");
  return {
    ok: true,
    type,
    sessionId: sid,
    fileName,
    relativePath: `records/${fileName}`,
  };
}

async function routeApi(req, res, pathname) {
  if (req.method === "OPTIONS") {
    sendJson(res, 200, { ok: true });
    return;
  }

  if (pathname === "/api/base-model/info" && req.method === "GET") {
    sendJson(res, 200, {
      provider: BASE_MODEL_CONFIG.provider || "-",
      model: BASE_MODEL_CONFIG.model || "-",
      version: BASE_MODEL_CONFIG.version || "-",
      status: isBaseModelReady() ? "ready" : "offline",
      mode: isBaseModelReady() ? "remote-base-llm" : "local-fallback",
      endpoint: BASE_MODEL_CONFIG.baseUrl || "",
      keyHint: maskKey(BASE_MODEL_CONFIG.apiKey),
      diagnostics: {
        lastSceneSource: runtimeState.lastSceneSource,
        lastSceneError: runtimeState.lastSceneError,
        lastSuggestSource: runtimeState.lastSuggestSource,
        lastSuggestError: runtimeState.lastSuggestError,
        lastEvalSource: runtimeState.lastEvalSource,
        lastEvalError: runtimeState.lastEvalError,
      },
    });
    return;
  }

  if (pathname === "/api/scenes/generate" && req.method === "POST") {
    const body = await readBody(req);
    const result = await generateScenesByBaseModel(body || {});
    sendJson(res, 200, result);
    return;
  }

  if (pathname === "/api/cases/suggest" && req.method === "POST") {
    const body = await readBody(req);
    const result = await suggestCaseByBaseModel(body || {});
    sendJson(res, 200, result);
    return;
  }

  if (pathname === "/api/projects/save" && req.method === "POST") {
    const body = await readBody(req);
    if (!body || typeof body !== "object") {
      sendJson(res, 400, { error: "project body required" });
      return;
    }
    const saved = saveProjectFile(body);
    sendJson(res, 200, saved);
    return;
  }

  if (pathname === "/api/projects/latest" && req.method === "GET") {
    const project = loadLatestProject();
    if (!project) {
      sendJson(res, 404, { error: "no saved project" });
      return;
    }
    sendJson(res, 200, project);
    return;
  }

  if (pathname === "/api/eval/run" && req.method === "POST") {
    const body = await readBody(req);
    const result = await runEvalPipeline(body || {});
    if (result.error) {
      sendJson(res, result.status || 400, { error: result.error });
      return;
    }
    sendJson(res, 200, result);
    return;
  }

  if (pathname === "/api/records/save" && req.method === "POST") {
    const body = await readBody(req);
    if (!body?.content || !body?.type) {
      sendJson(res, 400, { error: "type and content are required" });
      return;
    }
    const saved = saveMarkdownRecord(body);
    sendJson(res, 200, saved);
    return;
  }

  sendJson(res, 404, { error: "Not found" });
}

function staticContentType(filePath) {
  if (filePath.endsWith(".html")) return "text/html; charset=utf-8";
  if (filePath.endsWith(".js")) return "application/javascript; charset=utf-8";
  if (filePath.endsWith(".css")) return "text/css; charset=utf-8";
  if (filePath.endsWith(".json")) return "application/json; charset=utf-8";
  return "text/plain; charset=utf-8";
}

function routeStatic(req, res, pathname) {
  const target = pathname === "/" ? "/index.html" : pathname;
  const filePath = path.join(ROOT, target);
  if (!filePath.startsWith(ROOT)) {
    sendText(res, 403, "Forbidden", "text/plain; charset=utf-8", true);
    return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      sendText(res, 404, "Not found", "text/plain; charset=utf-8", true);
      return;
    }
    sendText(res, 200, data, staticContentType(filePath), true);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url, `http://${req.headers.host}`);
    const pathname = urlObj.pathname;
    if (pathname.startsWith("/api/")) {
      await routeApi(req, res, pathname);
      return;
    }
    routeStatic(req, res, pathname);
  } catch (err) {
    sendJson(res, 500, { error: err.message || "Internal error" });
  }
});

server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.error(`端口 ${PORT} 已被占用。可执行：lsof -i :${PORT} 后 kill，或在 .env 中修改 PORT。`);
    process.exit(1);
  }
  throw err;
});

server.listen(PORT, () => {
  ensureDir(RECORDS_DIR);
  ensureDir(PROJECTS_DIR);
  console.log(`Benchmark Studio running at http://localhost:${PORT}`);
  console.log(`Base model: ${isBaseModelReady() ? "READY" : "OFFLINE"}`);
  if (!isBaseModelReady()) {
    console.log("Hint: set BASE_LLM_BASE_URL / BASE_LLM_API_KEY / BASE_LLM_MODEL in .env");
  }
});
