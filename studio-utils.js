const DIMENSIONS = [
  "基准能力",
  "任务执行能力",
  "多样性",
  "泛化能力",
  "鲁棒性",
  "扩展性",
  "风险应对能力",
];

const SCENE_SEEDS = [
  "用户首次咨询",
  "多轮追问",
  "信息不完整",
  "情绪化投诉",
  "规则冲突",
  "跨语言表达",
  "上下文切换",
  "时效性要求",
  "越权请求",
  "敏感风险提问",
  "工具调用失败",
  "极端边界输入",
];

function makeId() {
  return Math.random().toString(36).slice(2, 11);
}

function styleBias(style) {
  if (style === "risk") return "风险强化";
  if (style === "task") return "任务强化";
  return "能力均衡";
}

function fallbackScenes({ domain = "通用业务", sceneCount = 12, style = "balanced" }) {
  const count = Math.max(3, Math.min(50, Number(sceneCount) || 12));
  const bias = styleBias(style);
  return Array.from({ length: count }, (_, i) => {
    const s = SCENE_SEEDS[i % SCENE_SEEDS.length];
    return {
      id: makeId(),
      title: `${domain} - ${s}`,
      feedback: `${bias} | 用户反馈：${i % 2 === 0 ? "期望更准确" : "期望更快速"}`,
      tags: [bias, i % 3 === 0 ? "高优先级" : "常规"],
    };
  });
}

function normalizeScenes(raw, expectedCount) {
  if (!Array.isArray(raw)) return null;
  const scenes = raw
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const title = String(item.title || item.name || "").trim();
      const feedback = String(item.feedback || item.userFeedback || "").trim();
      if (!title || !feedback) return null;
      let tags = item.tags;
      if (typeof tags === "string") {
        tags = tags
          .split(/[,，]/)
          .map((x) => x.trim())
          .filter(Boolean);
      }
      if (!Array.isArray(tags) || !tags.length) tags = ["自动生成"];
      return {
        id: String(item.id || makeId()),
        title,
        feedback,
        tags,
      };
    })
    .filter(Boolean);
  if (!scenes.length) return null;
  if (expectedCount && scenes.length > expectedCount) return scenes.slice(0, expectedCount);
  return scenes;
}

function fallbackCaseSuggest({ scene, questionType, difficulty, dimension, domain, goal }) {
  const tags = Array.isArray(scene?.tags) ? scene.tags : [];
  return {
    question: `【${questionType}】在场景「${scene?.title || "未命名"}」中，用户提出复杂需求时，AI 应如何响应？（难度：${difficulty}）`,
    context: `业务领域：${domain || "通用"}；测评目标：${goal || "未填写"}；历史反馈：${scene?.feedback || ""}；标签：${tags.join(",")}`,
    answer:
      "应先澄清关键条件，再按主任务步骤执行，最后给出风险提示与下一步建议；涉及合规或越权请求时转人工或降级处理。",
  };
}

function diagnose(score) {
  if (score >= 86) return "整体稳定，建议加强高风险样本占比并做对抗测试。";
  if (score >= 75) return "主要问题在策略一致性，建议优化系统提示词与异常分流。";
  if (score >= 65) return "任务执行链不稳，需补充错题集并增强语义歧义识别。";
  return "底模能力与策略均存在缺陷，建议先做模型替换或微调再迭代策略。";
}

function randomInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function buildBreakdown(base) {
  return Object.fromEntries(
    DIMENSIONS.map((d, i) => [
      d,
      Math.max(40, Math.min(98, base + ((i % 3) - 1) * randomInt(1, 8))),
    ])
  );
}

function localEvalResults(models, cases) {
  const n = Math.max(1, cases.length);
  return models.map((model) => {
    let sum = 0;
    const breakdownAcc = Object.fromEntries(DIMENSIONS.map((d) => [d, 0]));
    cases.forEach((c) => {
      const text = `${c.question || ""} ${c.answer || ""}`;
      const base = clamp(62 + Math.min(18, text.length / 40) + randomInt(-6, 10), 45, 95);
      sum += base;
      const bd = buildBreakdown(base);
      DIMENSIONS.forEach((d) => {
        breakdownAcc[d] += bd[d];
      });
    });
    const score = Math.round(sum / n);
    const breakdown = Object.fromEntries(
      DIMENSIONS.map((d) => [d, Math.round(breakdownAcc[d] / n)])
    );
    return {
      model,
      score,
      diagnosis: diagnose(score),
      breakdown,
    };
  });
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function projectMarkdown(project) {
  const meta = project.meta || {};
  const lines = [
    `# 评测数据集快照 · ${meta.projectName || "未命名项目"}`,
    "",
    `- 更新时间：${meta.updatedAt || new Date().toISOString()}`,
    `- 业务领域：${meta.domain || "-"}`,
    `- 基座模型：${meta.baseModelProvider || ""} ${meta.baseModelName || "-"} ${meta.baseModelVersion || ""}`.trim(),
    "",
    "## 测评目标",
    meta.goal || "_（空）_",
    "",
    `## 场景池（${(project.scenes || []).length}）`,
  ];
  (project.scenes || []).forEach((s, i) => {
    lines.push(`${i + 1}. **${s.title}** — ${s.feedback} · ${(s.tags || []).join(", ")}`);
  });
  lines.push("", `## 数据集（${(project.dataset || []).length}）`, "");
  (project.dataset || []).forEach((c, i) => {
    lines.push(
      `### ${i + 1}. ${c.type} · ${c.dimension} · ${c.difficulty}`,
      `- 场景：${c.scene}`,
      `- 考题：${c.question}`,
      `- 上下文：${c.context || "—"}`,
      `- 标准答案：${c.answer}`,
      ""
    );
  });
  return lines.join("\n");
}

module.exports = {
  DIMENSIONS,
  SCENE_SEEDS,
  makeId,
  fallbackScenes,
  normalizeScenes,
  fallbackCaseSuggest,
  diagnose,
  buildBreakdown,
  localEvalResults,
  projectMarkdown,
  clamp,
};
