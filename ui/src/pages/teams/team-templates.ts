import type { Agent, ProjectTeamDraft, TeamStepWorkspaceMode, TeamVerificationCheck } from "@paperclipai/shared";

export interface TeamTemplateRole {
  key: string;
  role: string;
  responsibility: string;
  managerKey: string | null;
  keywords: readonly string[];
}

export interface TeamTemplateReturnAlternate {
  condition: string;
  targetKey: string;
  action: string;
}

export interface TeamTemplateStep {
  title: string;
  roleKey: string;
  instruction: string;
  parallel: boolean;
  endsPrototype?: true;
  gateLabel?: string;
  workspaceMode?: TeamStepWorkspaceMode;
  returnRule?: {
    condition: string;
    pass: string;
    targetKey: string;
    action: string;
    maxReturns: number;
    alternateTargets?: readonly TeamTemplateReturnAlternate[];
  };
}

export interface TeamTemplate {
  id: string;
  name: string;
  badge: string;
  summary: string;
  purpose: string;
  roles: readonly TeamTemplateRole[];
  steps: readonly TeamTemplateStep[];
  ssotPaths: readonly string[];
  verificationChecks: readonly TeamVerificationCheck[];
}

export const GAME_STUDIO_TEMPLATES: readonly TeamTemplate[] = [
  {
    id: "game-prototype-studio",
    name: "独立游戏原型孵化团队",
    badge: "快速原型 · 2 阶段",
    summary: "5 角色串行 QA 与盲玩，支持 QA 按程序/策划问题分流退回，适合 30–40 分钟高频验证核心玩法。",
    purpose: "以最短周期验证可玩核心循环，通过串行 QA 与独立盲玩把关质量，验收通过后再推进正式产品化。",
    ssotPaths: ["docs/GDD.md", "docs/PLAYTEST-NOTES.md"],
    verificationChecks: [
      {
        name: "构建与静态检查",
        command: "pnpm build",
        criteria: "无编译错误、无未解析依赖，入口页面可正常加载。",
        required: true,
      },
      {
        name: "运行时零报错冒烟",
        criteria: "完成一局核心循环，浏览器控制台无未捕获异常或卡死状态。",
        required: true,
      },
    ],
    roles: [
      {
        key: "producer",
        role: "制作人",
        responsibility: "统筹目标、把控阶段范围与交付打包，汇总验收材料与试玩指引。",
        managerKey: null,
        keywords: ["制作人", "producer", "pm", "lead", "负责人", "总监"],
      },
      {
        key: "designer",
        role: "主策划",
        responsibility: "维护 GDD、核心玩法规则、数值平衡与玩家反馈拆解。",
        managerKey: "producer",
        keywords: ["策划", "designer", "design", "gameplay", "玩法"],
      },
      {
        key: "engineer",
        role: "玩法主程",
        responsibility: "实现可玩原型与正式版核心逻辑、渲染表现与性能调优。",
        managerKey: "producer",
        keywords: ["主程", "程序", "engineer", "dev", "coder", "开发"],
      },
      {
        key: "qa",
        role: "QA 测试",
        responsibility: "独立验证构建、边界条件与回归缺陷，并按故障归属分流退回。",
        managerKey: "producer",
        keywords: ["qa", "测试", "test", "验证", "质检"],
      },
      {
        key: "playtester",
        role: "独立试玩员",
        responsibility: "以真实玩家视角盲玩评估手感、引导与乐趣，不直接修改代码。",
        managerKey: "producer",
        keywords: ["试玩", "playtest", "盲玩", "体验", "玩家"],
      },
    ],
    steps: [
      {
        title: "立项范围与玩法方案",
        roleKey: "designer",
        instruction: "结合创意明确 3 分钟内可体验的核心循环、胜负条件与操作方式，更新 docs/GDD.md 并列出本轮不做清单。",
        parallel: false,
      },
      {
        title: "制作可试玩原型",
        roleKey: "engineer",
        instruction: "严格按 docs/GDD.md 实现可运行的单局原型，保留关键数值配置，完成自测与构建验证。",
        parallel: false,
      },
      {
        title: "QA 串行功能验收",
        roleKey: "qa",
        instruction: "独立运行并验证核心流程、边界输入与零控制台报错。程序崩溃或实现偏差退回主程；规则矛盾或数值失衡分流退回主策划。",
        parallel: false,
        returnRule: {
          condition: "存在阻塞 Bug 或构建/运行异常",
          pass: "功能与技术底线通过",
          targetKey: "engineer",
          action: "复现并修复缺陷，补齐自测记录后交回 QA 复测。",
          maxReturns: 3,
          alternateTargets: [
            {
              condition: "规则自相矛盾或数值体验失衡",
              targetKey: "designer",
              action: "修订 docs/GDD.md 规则或数值说明并确认改动范围后交回 QA 复核。",
            },
          ],
        },
      },
      {
        title: "独立盲玩体验评估",
        roleKey: "playtester",
        instruction: "在 QA 通过的稳定版本上盲玩至少两局，记录上手阻力、节奏爽点与劝退瞬间，更新 docs/PLAYTEST-NOTES.md。",
        parallel: false,
        returnRule: {
          condition: "核心体验不清晰或明显劝退",
          pass: "核心玩法体验达标",
          targetKey: "designer",
          action: "基于盲玩记录调整节奏、反馈或新手引导方案后交回复测。",
          maxReturns: 2,
        },
      },
      {
        title: "原型交付打包与验收说明",
        roleKey: "producer",
        instruction: "整理可试玩入口、版本亮点与门禁结果，上传交付附件并写入 team-delivery JSON 文档等待发起人验收原型。",
        parallel: false,
        endsPrototype: true,
      },
      {
        title: "正式产品工程化实现",
        roleKey: "engineer",
        instruction: "基于通过验收的原型补齐正式关卡、存档/设置、表现打磨与性能治理，在独立分支完成并自测。",
        parallel: false,
        workspaceMode: "isolated",
      },
      {
        title: "正式版回归测试",
        roleKey: "qa",
        instruction: "执行完整回归清单与自动化门禁检查，确认无 P0/P1 缺陷后放行交付。",
        parallel: false,
        returnRule: {
          condition: "回归发现缺陷或门禁未通过",
          pass: "正式版回归通过",
          targetKey: "engineer",
          action: "修复回归缺陷并重新通过全部构建与冒烟门禁后交回复测。",
          maxReturns: 3,
        },
      },
      {
        title: "发布候选包交付",
        roleKey: "producer",
        instruction: "汇总正式版产物、变更日志、试玩说明与门禁结论，写入 team-delivery 文档提交发布前验收。",
        parallel: false,
      },
    ],
  },
  {
    id: "game-production-studio",
    name: "商业游戏产品研发团队",
    badge: "多里程碑 · 美术/TA/音频 · Worktree",
    summary: "8 角色 4 里程碑（概念立项 → 可玩原型 → 垂直切片 → 正式产品），内置 Git Worktree 并行隔离、美术/音频规范与 4 路 QA 分流。",
    purpose: "面向中小型商业游戏研发，通过多里程碑人工门禁、SSOT 文档基线、独立 Worktree 并行管线与自动化构建红线交付可发布产品。",
    ssotPaths: [
      "docs/GDD.md",
      "docs/TECH-SPEC.md",
      "docs/ASSET-SPEC.md",
      "docs/BALANCE-TABLE.md",
      "docs/RELEASE-CHECKLIST.md",
    ],
    verificationChecks: [
      {
        name: "无头构建（Headless Build）",
        command: "pnpm build",
        criteria: "目标平台无头构建退出码为 0，无缺失资源引用。",
        required: true,
      },
      {
        name: "类型与脚本静态检查",
        command: "pnpm typecheck",
        criteria: "类型检查与脚本静态检查零报错。",
        required: true,
      },
      {
        name: "美术与音频资产规范",
        criteria: "模型面数/骨骼绑定/贴图尺寸/LOD 与音频响度符合 docs/ASSET-SPEC.md 红线。",
        required: true,
      },
      {
        name: "自动冒烟与性能红线",
        criteria: "主流程自动冒烟通过，目标分辨率下帧率与内存占用满足 docs/TECH-SPEC.md 要求。",
        required: true,
      },
    ],
    roles: [
      {
        key: "producer",
        role: "制作人",
        responsibility: "把控里程碑节奏、跨职能集成、风险收敛与发布候选验收打包。",
        managerKey: null,
        keywords: ["制作人", "producer", "pm", "总监", "lead"],
      },
      {
        key: "designer",
        role: "主策划",
        responsibility: "维护 GDD、系统架构、关卡与数值平衡表。",
        managerKey: "producer",
        keywords: ["策划", "designer", "design", "数值"],
      },
      {
        key: "gameplay",
        role: "玩法主程",
        responsibility: "负责核心玩法系统、状态机、技术架构与构建脚本。",
        managerKey: "producer",
        keywords: ["主程", "玩法", "gameplay", "engineer", "程序", "dev"],
      },
      {
        key: "ui",
        role: "UI 与表现工程师",
        responsibility: "负责 HUD、菜单交互、镜头动效、特效集成与多分辨率适配。",
        managerKey: "gameplay",
        keywords: ["ui", "前端", "表现", "frontend", "client", "交互"],
      },
      {
        key: "ta",
        role: "美术与技术美术（TA）",
        responsibility: "负责角色/场景资产、动作绑定、Shader 表现与 docs/ASSET-SPEC.md 规范校验。",
        managerKey: "producer",
        keywords: ["美术", "ta", "art", "视觉", "模型", "动画", "3d"],
      },
      {
        key: "audio",
        role: "音频设计师",
        responsibility: "负责 BGM、战斗/UI 音效、动态混音与响度规范落地。",
        managerKey: "producer",
        keywords: ["音频", "audio", "音乐", "音效", "sound"],
      },
      {
        key: "qa",
        role: "QA 测试",
        responsibility: "执行构建/性能/资产门禁与系统测试，按责任归属精准分流退回。",
        managerKey: "producer",
        keywords: ["qa", "测试", "test", "质检"],
      },
      {
        key: "playtester",
        role: "独立试玩员",
        responsibility: "独立盲玩评估核心乐趣、情绪曲线与视听沉浸感。",
        managerKey: "producer",
        keywords: ["试玩", "playtest", "盲玩", "体验"],
      },
    ],
    steps: [
      {
        title: "概念立项与 GDD 基线",
        roleKey: "designer",
        instruction: "确定核心体验支柱、目标受众、核心循环与美术/技术约束，落地 docs/GDD.md 与 docs/BALANCE-TABLE.md。",
        parallel: false,
      },
      {
        title: "技术架构与资产规范基线",
        roleKey: "gameplay",
        instruction: "输出引擎/目录结构、性能预算、自动化构建脚本规范，更新 docs/TECH-SPEC.md。",
        parallel: true,
      },
      {
        title: "视觉风格与资产红线定义",
        roleKey: "ta",
        instruction: "明确模型面数、贴图尺寸、骨骼动作命名与特效预算，写入 docs/ASSET-SPEC.md，完成立项阶段收口。",
        parallel: false,
        gateLabel: "概念立项",
      },
      {
        title: "白盒可玩原型开发",
        roleKey: "gameplay",
        instruction: "用占位资产快速实现完整可玩核心循环，验证机制趣味与操作手感。",
        parallel: false,
        workspaceMode: "isolated",
      },
      {
        title: "原型 QA 验证与盲玩收口",
        roleKey: "qa",
        instruction: "验证原型可运行性与核心循环闭环；交付前附上试玩入口与 team-delivery 文档等待原型验收。",
        parallel: false,
        endsPrototype: true,
        returnRule: {
          condition: "原型存在阻塞缺陷或核心循环断链",
          pass: "白盒原型可稳定试玩",
          targetKey: "gameplay",
          action: "修复阻塞缺陷并重新验证核心循环后交回 QA。",
          maxReturns: 3,
          alternateTargets: [
            {
              condition: "核心规则或数值节奏明显失衡",
              targetKey: "designer",
              action: "调整 docs/GDD.md 与数值表并同步改动项后交回 QA。",
            },
          ],
        },
      },
      {
        title: "垂直切片：玩法系统实现",
        roleKey: "gameplay",
        instruction: "在独立 Worktree 分支实现垂直切片完整系统与关卡逻辑，确保无头构建与类型检查通过。",
        parallel: false,
        workspaceMode: "isolated",
      },
      {
        title: "垂直切片：UI 与交互表现",
        roleKey: "ui",
        instruction: "在独立 Worktree 分支落地 HUD、战斗反馈、动效与多分辨率适配。",
        parallel: true,
        workspaceMode: "isolated",
      },
      {
        title: "垂直切片：角色/场景/动作资产",
        roleKey: "ta",
        instruction: "在独立 Worktree 分支交付垂直切片正式模型、动作绑定、材质与特效，全部符合 docs/ASSET-SPEC.md。",
        parallel: true,
        workspaceMode: "isolated",
      },
      {
        title: "垂直切片：音效与动态混音",
        roleKey: "audio",
        instruction: "在独立 Worktree 分支交付核心 BGM 与关键交互音效，确保响度与格式达标。",
        parallel: true,
        workspaceMode: "isolated",
      },
      {
        title: "垂直切片集成与 QA 多路验收",
        roleKey: "qa",
        instruction: "在集成后的构建上执行全部自动化门禁（无头构建/静态检查/资产规范/性能冒烟），按缺陷归属分流退回对应职能。",
        parallel: false,
        returnRule: {
          condition: "玩法逻辑、崩溃或性能不达标",
          pass: "垂直切片门禁全部通过",
          targetKey: "gameplay",
          action: "修复程序与性能缺陷并重跑构建/冒烟门禁后交回 QA。",
          maxReturns: 4,
          alternateTargets: [
            {
              condition: "UI 错位、交互异常或镜头动效问题",
              targetKey: "ui",
              action: "修复 UI 表现与交互缺陷后交回 QA 复测。",
            },
            {
              condition: "模型/动作/贴图/特效缺陷或超规范预算",
              targetKey: "ta",
              action: "按 docs/ASSET-SPEC.md 修正资产并附校验结果后交回 QA。",
            },
            {
              condition: "玩法规则、关卡节奏或数值平衡问题",
              targetKey: "designer",
              action: "更新 docs/GDD.md 与 docs/BALANCE-TABLE.md 后交回 QA 复核。",
            },
          ],
        },
      },
      {
        title: "垂直切片独立盲玩与里程碑交付",
        roleKey: "playtester",
        instruction: "完整盲玩垂直切片并输出体验报告与 team-delivery 文档，等待发起人验收垂直切片。",
        parallel: false,
        gateLabel: "垂直切片",
      },
      {
        title: "全量内容量产与优化",
        roleKey: "gameplay",
        instruction: "按已验收的垂直切片标准完成剩余内容、存档、本地化与性能优化，更新 docs/RELEASE-CHECKLIST.md。",
        parallel: false,
        workspaceMode: "isolated",
      },
      {
        title: "RC 全量回归与发布候选交付",
        roleKey: "producer",
        instruction: "汇总 QA 全量回归结论、全部门禁结果与发布候选包，写入 team-delivery 文档提交发布前验收。",
        parallel: false,
      },
    ],
  },
];

export function suggestTemplateAssignments(
  template: TeamTemplate,
  agents: readonly Pick<Agent, "id" | "name" | "title" | "role">[],
): Record<string, string> {
  const result: Record<string, string> = {};
  const used = new Set<string>();
  for (const slot of template.roles) {
    const match = agents.find(agent => {
      if (used.has(agent.id)) return false;
      const haystack = `${agent.name} ${agent.title ?? ""} ${agent.role ?? ""}`.toLocaleLowerCase();
      return slot.keywords.some(kw => haystack.includes(kw.toLocaleLowerCase()));
    });
    if (match) {
      result[slot.key] = match.id;
      used.add(match.id);
    }
  }
  let cursor = 0;
  for (const slot of template.roles) {
    if (result[slot.key]) continue;
    const avoid = new Set<string>();
    for (const step of template.steps) {
      if (!step.returnRule) continue;
      if (step.roleKey === slot.key && result[step.returnRule.targetKey]) avoid.add(result[step.returnRule.targetKey]!);
      if (step.returnRule.targetKey === slot.key && result[step.roleKey]) avoid.add(result[step.roleKey]!);
    }
    const unused = agents.find(agent => !used.has(agent.id) && !avoid.has(agent.id))
      ?? agents.find(agent => !used.has(agent.id));
    if (unused) {
      result[slot.key] = unused.id;
      used.add(unused.id);
      continue;
    }
    if (agents.length > 0) {
      const distinct = agents.find((_, idx) => !avoid.has(agents[(cursor + idx) % agents.length]!.id));
      const picked = distinct ?? agents[cursor % agents.length]!;
      result[slot.key] = picked.id;
      cursor++;
    }
  }
  return result;
}

export function instantiateTeamTemplate(
  template: TeamTemplate,
  assignments: Record<string, string>,
): ProjectTeamDraft {
  const leadSlot = template.roles.find(r => r.managerKey === null) ?? template.roles[0]!;
  const leadAgentId = assignments[leadSlot.key] ?? "";

  // Merge duplicate agent assignments cleanly so users with fewer agents than
  // template roles can still instantiate a valid draft and refine it in editor.
  const memberByAgent = new Map<string, {
    agentId: string;
    role: string;
    responsibility: string;
    managerId: string | null;
  }>();
  for (const slot of template.roles) {
    const agentId = assignments[slot.key];
    if (!agentId) continue;
    const existing = memberByAgent.get(agentId);
    if (existing) {
      existing.role = `${existing.role} / ${slot.role}`.slice(0, 80);
      existing.responsibility = `${existing.responsibility} ${slot.responsibility}`.trim().slice(0, 1200);
      continue;
    }
    const rawManager = slot.managerKey ? assignments[slot.managerKey] : null;
    const managerId = agentId === leadAgentId
      ? null
      : (rawManager && rawManager !== agentId ? rawManager : leadAgentId || null);
    memberByAgent.set(agentId, {
      agentId,
      role: slot.role,
      responsibility: slot.responsibility,
      managerId,
    });
  }

  // Break any accidental manager cycle created by role merging by anchoring to lead.
  for (const member of memberByAgent.values()) {
    if (member.agentId === leadAgentId) { member.managerId = null; continue; }
    const seen = new Set<string>([member.agentId]);
    let cur = member.managerId ? memberByAgent.get(member.managerId) : undefined;
    let valid = false;
    while (cur) {
      if (cur.agentId === leadAgentId) { valid = true; break; }
      if (seen.has(cur.agentId)) break;
      seen.add(cur.agentId);
      cur = cur.managerId ? memberByAgent.get(cur.managerId) : undefined;
    }
    if (!valid) member.managerId = leadAgentId || null;
  }

  const steps: ProjectTeamDraft["steps"] = template.steps.map(step => {
    const agentId = assignments[step.roleKey] ?? "";
    const rule = step.returnRule;
    let returnRule: ProjectTeamDraft["steps"][number]["returnRule"];
    if (rule) {
      const targetId = assignments[rule.targetKey] ?? "";
      const seenTargets = new Set<string>([agentId, targetId].filter(Boolean));
      const alternates = rule.alternateTargets
        ?.map(alt => ({
          condition: alt.condition,
          agentId: assignments[alt.targetKey] ?? "",
          action: alt.action,
        }))
        .filter(alt => {
          if (!alt.agentId || seenTargets.has(alt.agentId)) return false;
          seenTargets.add(alt.agentId);
          return true;
        });
      returnRule = {
        condition: rule.condition,
        pass: rule.pass,
        agentId: targetId === agentId ? "" : targetId,
        action: rule.action,
        maxReturns: rule.maxReturns,
        ...(alternates?.length ? { alternateTargets: alternates } : {}),
      };
    }
    return {
      title: step.title,
      agentId,
      instruction: step.instruction,
      parallel: step.parallel,
      ...(step.endsPrototype ? { endsPrototype: true as const } : {}),
      ...(step.gateLabel ? { gateLabel: step.gateLabel } : {}),
      ...(step.workspaceMode ? { workspaceMode: step.workspaceMode } : {}),
      ...(returnRule ? { returnRule } : {}),
    };
  });

  return {
    name: template.name,
    purpose: template.purpose,
    leadAgentId,
    members: [...memberByAgent.values()],
    steps,
    ssotPaths: [...template.ssotPaths],
    verificationChecks: template.verificationChecks.map(c => ({ ...c })),
  };
}
