const dimensions = [
  "基准能力",
  "任务执行能力",
  "多样性",
  "泛化能力",
  "鲁棒性",
  "扩展性",
  "风险应对能力",
];

const API_BASE =
  typeof location !== "undefined" && location.protocol.startsWith("http")
    ? location.origin
    : "http://localhost:8790";

const API = {
  baseInfo: `${API_BASE}/api/base-model/info`,
  generateScenes: `${API_BASE}/api/scenes/generate`,
  suggestCase: `${API_BASE}/api/cases/suggest`,
  saveProject: `${API_BASE}/api/projects/save`,
  latestProject: `${API_BASE}/api/projects/latest`,
  evalRun: `${API_BASE}/api/eval/run`,
  saveRecord: `${API_BASE}/api/records/save`,
};

const state = {
  scenes: [],
  selectedScene: null,
  editingSceneId: null,
  cases: [],
  eval: [],
  baseModelInfo: null,
};

const $ = (id) => document.getElementById(id);
const uid = () => Math.random().toString(36).slice(2, 9);

async function init() {
  renderDimensionChips();
  bindEvents();
  initBaseModelCardCollapse();
  await loadBaseModelInfo();
  await restoreProject();
  renderDataset();
}

function initBaseModelCardCollapse() {
  const card = $("baseModelCard");
  const btn = $("baseModelToggleBtn");
  const body = $("baseModelBody");
  if (!card || !btn || !body) return;

  const storageKey = "benchmarkStudio.baseModelCard.collapsed";
  const applyCollapsed = (collapsed) => {
    card.classList.toggle("is-collapsed", collapsed);
    btn.setAttribute("aria-expanded", collapsed ? "false" : "true");
    btn.title = collapsed ? "展开" : "折叠";
  };

  try {
    applyCollapsed(localStorage.getItem(storageKey) === "1");
  } catch {
    applyCollapsed(false);
  }

  btn.addEventListener("click", () => {
    const collapsed = !card.classList.contains("is-collapsed");
    applyCollapsed(collapsed);
    try {
      localStorage.setItem(storageKey, collapsed ? "1" : "0");
    } catch {
      /* ignore */
    }
  });
}

async function loadBaseModelInfo() {
  try {
    const info = await apiGet(API.baseInfo);
    state.baseModelInfo = info;
    renderBaseModelInfo(info);
  } catch {
    renderBaseModelInfo({
      provider: "未连接",
      model: "未获取",
      version: "-",
      status: "offline",
      mode: "fallback",
      endpoint: API_BASE,
      keyHint: "-",
    });
  }
}

function renderBaseModelInfo(info) {
  const root = $("baseModelInfo");
  if (!root) return;
  const ok = info.status === "ready";
  const diag = info.diagnostics || {};
  const latestMsg =
    diag.lastSceneError || diag.lastSuggestError || diag.lastEvalError || "";

  root.innerHTML = `
    <div class="base-chip"><b>Provider</b><div class="base-value">${escapeHtml(info.provider || "-")}</div></div>
    <div class="base-chip"><b>Model</b><div class="base-value">${escapeHtml(info.model || "-")}</div></div>
    <div class="base-chip"><b>Version</b><div class="base-value">${escapeHtml(info.version || "-")}</div></div>
    <div class="base-chip"><b>Status</b><div class="base-value"><span class="tag ${ok ? "tag-ok" : "tag-warn"}">${ok ? "READY" : "OFFLINE"}</span> <small>${escapeHtml(info.mode || "")}</small></div></div>
    <div class="base-chip"><b>Endpoint</b><div class="base-value">${escapeHtml(info.endpoint || "-")}</div></div>
    <div class="base-chip"><b>Key Hint</b><div class="base-value">${escapeHtml(info.keyHint || "-")}</div></div>
    <div class="base-chip"><b>Last Scene</b><div class="base-value">${escapeHtml(diag.lastSceneSource || "none")}</div></div>
    <div class="base-chip"><b>Last Suggest</b><div class="base-value">${escapeHtml(diag.lastSuggestSource || "none")}</div></div>
    <div class="base-chip"><b>Last Eval</b><div class="base-value">${escapeHtml(diag.lastEvalSource || "none")}</div></div>
    <div class="base-chip"><b>Last Error</b><div class="base-value">${escapeHtml(latestMsg || "-")}</div></div>
  `;
}

function renderDimensionChips() {
  $("dimensionChips").innerHTML = dimensions
    .map((d) => `<span class="chip">${d}</span>`)
    .join("");
}

function bindEvents() {
  $("generateSceneBtn").addEventListener("click", generateScenes);
  $("saveLeftSceneBtn").addEventListener("click", saveLeftSceneEdit);
  $("addManualSceneBtn").addEventListener("click", addManualScene);
  $("addCaseBtn").addEventListener("click", addCase);
  $("autoFillBtn").addEventListener("click", autoFillFromScene);
  $("searchInput").addEventListener("input", renderDataset);
  $("filterType").addEventListener("change", renderDataset);
  $("exportBtn").addEventListener("click", exportJson);
  $("saveAllBtn").addEventListener("click", saveProject);
  $("mockEvalBtn").addEventListener("click", () => runEval("mock"));
  $("runEvalBtn").addEventListener("click", () => runEval("api"));
}

async function apiPost(url, body) {
  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body || {}),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(data.error || `请求失败 ${resp.status}`);
  return data;
}

async function apiGet(url) {
  const resp = await fetch(url);
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(data.error || `请求失败 ${resp.status}`);
  return data;
}

function setButtonLoading(btn, loading, label) {
  if (!btn) return;
  if (loading) {
    btn.dataset.prevLabel = btn.textContent;
    btn.disabled = true;
    btn.textContent = label || "处理中…";
  } else {
    btn.disabled = false;
    btn.textContent = btn.dataset.prevLabel || btn.textContent;
  }
}

async function generateScenes() {
  const btn = $("generateSceneBtn");
  setButtonLoading(btn, true, "生成中…");
  const payload = {
    domain: $("domain").value.trim() || "通用业务",
    goal: $("goal").value.trim(),
    sceneCount: Number($("sceneCount").value || 12),
    style: $("sceneStyle").value,
    baseModelDesc: $("baseModelDesc").value.trim(),
  };

  try {
    const result = await apiPost(API.generateScenes, payload);
    state.scenes = (result.scenes || []).map((s) => ({
      ...s,
      id: s.id || uid(),
    }));
    renderScenes();
    const src = result._meta?.source || "unknown";
    if (src === "fallback") {
      alert(`场景已生成（本地 fallback${result._meta?.error ? "：" + result._meta.error : ""}）`);
    }
  } catch (err) {
    alert(`场景生成失败：${err.message}\n请确认已启动 node server.js`);
  } finally {
    setButtonLoading(btn, false);
    await loadBaseModelInfo();
  }
}

function renderScenes() {
  const root = $("sceneList");
  root.innerHTML = "";
  const tpl = $("sceneItemTpl");

  state.scenes.forEach((scene) => {
    const tags = Array.isArray(scene.tags) ? scene.tags : [];
    const node = tpl.content.cloneNode(true);
    node.querySelector("h3").textContent = scene.title;
    node.querySelector(".scene-meta").textContent = `${scene.feedback} · ${tags.join(", ")}`;
    node.querySelector(".edit-scene").addEventListener("click", () => {
      state.editingSceneId = scene.id;
      $("leftSceneTitle").value = scene.title;
      $("leftSceneFeedback").value = scene.feedback;
    });
    node.querySelector(".choose-scene").addEventListener("click", () => {
      state.selectedScene = scene;
      alert(`已选择场景：${scene.title}`);
    });
    root.appendChild(node);
  });
}

function saveLeftSceneEdit() {
  const id = state.editingSceneId;
  if (!id) {
    alert("请先点击某条场景的“编辑”");
    return;
  }
  const title = $("leftSceneTitle").value.trim();
  const feedback = $("leftSceneFeedback").value.trim();
  if (!title || !feedback) {
    alert("请填写典型场景和用户反馈场景");
    return;
  }
  const item = state.scenes.find((s) => s.id === id);
  if (!item) return;
  item.title = title;
  item.feedback = feedback;
  if (state.selectedScene?.id === item.id) state.selectedScene = item;
  renderScenes();
}

function addManualScene() {
  const title = $("manualSceneTitle").value.trim();
  const feedback = $("manualSceneFeedback").value.trim();
  const tagsRaw = $("manualSceneTags").value.trim();
  if (!title || !feedback) {
    alert("请先填写右侧的典型场景和用户反馈场景");
    return;
  }
  const tags = tagsRaw ? tagsRaw.split(",").map((x) => x.trim()).filter(Boolean) : ["手动添加"];
  state.scenes.unshift({ id: uid(), title, feedback, tags });
  clearInputs(["manualSceneTitle", "manualSceneFeedback", "manualSceneTags"]);
  renderScenes();
}

function addCase() {
  const item = {
    id: uid(),
    type: $("questionType").value,
    difficulty: $("difficulty").value,
    dimension: $("dimensionSelect").value,
    question: $("question").value.trim(),
    context: $("context").value.trim(),
    answer: $("answer").value.trim(),
    scene: state.selectedScene?.title || "未关联场景",
  };

  if (!item.question || !item.answer) {
    alert("请至少填写考题和标准答案");
    return;
  }

  state.cases.unshift(item);
  clearInputs(["question", "context", "answer"]);
  renderDataset();
}

async function autoFillFromScene() {
  if (!state.selectedScene) {
    alert("请先在场景列表中选择一个场景");
    return;
  }

  const btn = $("autoFillBtn");
  setButtonLoading(btn, true, "补全中…");
  try {
    const result = await apiPost(API.suggestCase, {
      scene: state.selectedScene,
      questionType: $("questionType").value,
      difficulty: $("difficulty").value,
      dimension: $("dimensionSelect").value,
      domain: $("domain").value.trim(),
      goal: $("goal").value.trim(),
    });
    $("question").value = result.question || "";
    $("context").value = result.context || "";
    $("answer").value = result.answer || "";
  } catch (err) {
    alert(`题目补全失败：${err.message}`);
  } finally {
    setButtonLoading(btn, false);
    await loadBaseModelInfo();
  }
}

function renderDataset() {
  const kw = $("searchInput").value.trim();
  const ft = $("filterType").value;
  const filtered = state.cases.filter((c) => {
    const hitType = ft === "all" || c.type === ft;
    const hitKw =
      !kw ||
      [c.question, c.dimension, c.type, c.scene].join("|").toLowerCase().includes(kw.toLowerCase());
    return hitType && hitKw;
  });

  const byType = ["特训题", "错题集", "标准题"].map(
    (t) => `${t}: ${state.cases.filter((c) => c.type === t).length}`
  );
  $("datasetStats").textContent = `总题量 ${state.cases.length} | ${byType.join(" | ")}`;

  const table = filtered.length
    ? `<table>
      <thead><tr><th>策略</th><th>维度</th><th>难度</th><th>考题</th><th>场景</th><th>标准答案</th></tr></thead>
      <tbody>${filtered
        .map(
          (c) => `<tr>
          <td>${c.type}</td><td>${c.dimension}</td><td>${c.difficulty}</td>
          <td>${escapeHtml(c.question)}</td><td>${escapeHtml(c.scene)}</td><td>${escapeHtml(c.answer)}</td>
        </tr>`
        )
        .join("")}</tbody>
    </table>`
    : `<p style="padding:12px; color: var(--muted);">暂无数据，请先添加题目。</p>`;

  $("datasetTable").innerHTML = table;
}

async function runEval(mode) {
  if (!state.cases.length) {
    alert("请先准备数据集再进行评测");
    return;
  }

  const btn = mode === "mock" ? $("mockEvalBtn") : $("runEvalBtn");
  setButtonLoading(btn, true, "评测中…");

  const body = {
    mode,
    dataset: state.cases,
    models: parseModels(),
    apiBase: $("apiBase").value.trim(),
    apiKey: $("apiKey").value.trim(),
  };

  try {
    const result = await apiPost(API.evalRun, body);
    state.eval = result.eval || [];
    renderEval();
    const meta = result._meta || {};
    let msg = `评测完成（${meta.source || mode}）`;
    if (meta.truncated) msg += `，已抽样前 ${meta.casesUsed} 题`;
    if (meta.error) msg += `\n${meta.error}`;
    alert(msg);

    if (state.eval.length) {
      await apiPost(API.saveRecord, {
        type: "eval",
        title: $("projectName").value || "评测结果",
        content: buildEvalMarkdown(state.eval, meta),
      }).catch(() => {});
    }
  } catch (err) {
    alert(`评测失败：${err.message}`);
  } finally {
    setButtonLoading(btn, false);
    await loadBaseModelInfo();
  }
}

function buildEvalMarkdown(evalRows, meta) {
  const lines = [
    `# 候选模型评测结果 · ${$("projectName").value || "未命名"}`,
    "",
    `- 时间：${new Date().toISOString()}`,
    `- 模式：${meta?.source || "-"}`,
    `- 题量：${meta?.casesUsed || state.cases.length}`,
    "",
  ];
  evalRows.forEach((r) => {
    lines.push(`## ${r.model}`, `- 总分：**${r.score}**`, `- 诊断：${r.diagnosis}`, "");
    if (r.breakdown) {
      lines.push("| 维度 | 分数 |", "| --- | --- |");
      Object.entries(r.breakdown).forEach(([k, v]) => lines.push(`| ${k} | ${v} |`));
      lines.push("");
    }
  });
  return lines.join("\n");
}

function renderEval() {
  const root = $("evalResult");
  root.innerHTML = state.eval
    .map(
      (r) => `<article class="eval-card">
        <strong>${escapeHtml(r.model)}</strong>
        <div class="score ${r.score < 75 ? "warn" : ""}">${r.score}</div>
        <p>${escapeHtml(r.diagnosis)}</p>
        <small>${Object.entries(r.breakdown || {})
          .map(([k, v]) => `${k}:${v}`)
          .join(" | ")}</small>
      </article>`
    )
    .join("");
}

function parseModels() {
  const raw = $("models").value.trim();
  return raw ? raw.split(",").map((x) => x.trim()).filter(Boolean) : ["baseline-model", "candidate-model"];
}

function buildProjectPayload() {
  const info = state.baseModelInfo || {};
  return {
    meta: {
      projectName: $("projectName").value,
      domain: $("domain").value,
      goal: $("goal").value,
      baseModelProvider: info.provider || "",
      baseModelName: info.model || "",
      baseModelVersion: info.version || "",
      baseModelDesc: $("baseModelDesc")?.value?.trim() || "",
      updatedAt: new Date().toISOString(),
    },
    scenes: state.scenes,
    dataset: state.cases,
    eval: state.eval,
  };
}

function applyProject(parsed) {
  $("projectName").value = parsed.meta?.projectName || "";
  $("domain").value = parsed.meta?.domain || "";
  $("goal").value = parsed.meta?.goal || "";
  if ($("baseModelDesc")) {
    $("baseModelDesc").value = parsed.meta?.baseModelDesc || "";
  }
  state.scenes = parsed.scenes || [];
  state.cases = parsed.dataset || [];
  state.eval = parsed.eval || [];
  renderScenes();
  renderDataset();
  renderEval();
}

async function saveProject() {
  const project = buildProjectPayload();
  localStorage.setItem("benchmarkStudioProject", JSON.stringify(project));

  const btn = $("saveAllBtn");
  setButtonLoading(btn, true, "保存中…");
  try {
    const saved = await apiPost(API.saveProject, project);
    await apiPost(API.saveRecord, {
      type: "dataset",
      sessionId: saved.sessionId,
      title: project.meta.projectName || "数据集快照",
      content: buildDatasetMarkdown(project),
    });
    alert(`已保存：本地浏览器 + 服务端 projects/${saved.fileName}`);
  } catch (err) {
    alert(`服务端保存失败（已写入本地）：${err.message}`);
  } finally {
    setButtonLoading(btn, false);
  }
}

function buildDatasetMarkdown(project) {
  const meta = project.meta || {};
  const lines = [
    `# 评测数据集快照 · ${meta.projectName || "未命名"}`,
    "",
    `- 更新时间：${meta.updatedAt || ""}`,
    `- 领域：${meta.domain || "-"}`,
    `- 基座：${meta.baseModelProvider || ""} ${meta.baseModelName || "-"} ${meta.baseModelVersion || ""}`.trim(),
    "",
    "## 测评目标",
    meta.goal || "_（空）_",
    "",
    `## 场景（${(project.scenes || []).length}）`,
  ];
  (project.scenes || []).forEach((s, i) => {
    lines.push(`${i + 1}. **${s.title}** — ${s.feedback}`);
  });
  lines.push("", `## 题目（${(project.dataset || []).length}）`);
  (project.dataset || []).forEach((c, i) => {
    lines.push(
      `### ${i + 1}. ${c.type} · ${c.dimension}`,
      `- 考题：${c.question}`,
      `- 标准答案：${c.answer}`,
      ""
    );
  });
  return lines.join("\n");
}

async function restoreProject() {
  const raw = localStorage.getItem("benchmarkStudioProject");
  if (raw) {
    try {
      applyProject(JSON.parse(raw));
    } catch {
      // ignore
    }
  }

  try {
    const remote = await apiGet(API.latestProject);
    if (!remote?.meta) return;
    if (!raw) {
      applyProject(remote);
      return;
    }
    const local = JSON.parse(raw);
    const remoteTs = Date.parse(remote.meta?.updatedAt || 0);
    const localTs = Date.parse(local.meta?.updatedAt || 0);
    if (remoteTs > localTs) applyProject(remote);
  } catch {
    // no server project
  }
}

function exportJson() {
  const payload = {
    projectName: $("projectName").value || "未命名项目",
    dataset: state.cases,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${payload.projectName.replace(/\s+/g, "_")}_dataset.json`;
  a.click();
  URL.revokeObjectURL(a.href);
}

function clearInputs(ids) {
  ids.forEach((id) => ($(id).value = ""));
}

function escapeHtml(v) {
  return String(v)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

init();
