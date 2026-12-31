import { useMemo, useState } from "react";
import { CheckCircle2, Layers, ShieldCheck } from "lucide-react";
import type { Agent, ProjectTeamDraft } from "@paperclipai/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect } from "@/components/ui/select";
import { Link } from "@/lib/router";
import {
  GAME_STUDIO_TEMPLATES, instantiateTeamTemplate, suggestTemplateAssignments, type TeamTemplate,
} from "./team-templates";

interface Props {
  agents: Agent[];
  onClose: () => void;
  onApply: (draft: ProjectTeamDraft) => void;
}

export function TeamTemplateDialog({ agents, onClose, onApply }: Props) {
  const [selectedId, setSelectedId] = useState(GAME_STUDIO_TEMPLATES[0]!.id);
  const template: TeamTemplate = GAME_STUDIO_TEMPLATES.find(t => t.id === selectedId) ?? GAME_STUDIO_TEMPLATES[0]!;
  const [overrides, setOverrides] = useState<Record<string, Record<string, string>>>({});
  const suggested = useMemo(() => suggestTemplateAssignments(template, agents), [template, agents]);
  const assignments = { ...suggested, ...(overrides[template.id] ?? {}) };
  const allAssigned = template.roles.every(r => Boolean(assignments[r.key]));

  function setRoleAgent(roleKey: string, agentId: string) {
    setOverrides(prev => ({
      ...prev,
      [template.id]: { ...(prev[template.id] ?? {}), [roleKey]: agentId },
    }));
  }

  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent className="flex max-h-(--sz-calc-18) flex-col sm:max-w-2xl" aria-describedby={undefined}>
      <DialogHeader><DialogTitle>从游戏研发模板快速建队</DialogTitle></DialogHeader>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-1 text-sm">
        <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="选择团队模板">
          {GAME_STUDIO_TEMPLATES.map(item => {
            const active = item.id === template.id;
            return <button key={item.id} type="button" role="radio" aria-checked={active}
              onClick={() => setSelectedId(item.id)}
              className={`flex flex-col gap-1.5 rounded-lg border p-3 text-left transition-colors ${active ? "border-foreground bg-accent" : "hover:bg-muted/50"}`}>
              <span className="flex items-center justify-between gap-2">
                <strong className="text-sm font-semibold">{item.name}</strong>
                <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">{item.badge}</span>
              </span>
              <span className="text-xs leading-relaxed text-muted-foreground">{item.summary}</span>
            </button>;
          })}
        </div>

        <section className="space-y-2 rounded-lg bg-muted/50 p-3 text-xs leading-relaxed">
          <div className="flex flex-wrap items-center gap-3 font-medium text-foreground">
            <span className="flex items-center gap-1"><Layers className="size-3.5"/>{template.roles.length} 个角色 · {template.steps.length} 个步骤</span>
            <span className="flex items-center gap-1"><ShieldCheck className="size-3.5"/>{template.verificationChecks.length} 项自动化门禁</span>
            <span className="flex items-center gap-1"><CheckCircle2 className="size-3.5"/>{template.ssotPaths.length} 份 SSOT 基线文档</span>
          </div>
          <p className="text-muted-foreground">{template.purpose}</p>
        </section>

        {!agents.length ? (
          <p className="rounded-lg border p-3 text-sm text-muted-foreground">
            当前组织还没有可用 Agent。请先 <Link to="/agents/new" target="_blank" rel="noreferrer" className="underline">接入至少两位 Agent ↗</Link> 后再套用模板。
          </p>
        ) : (
          <section className="space-y-2">
            <h3 className="font-medium">为模板角色分配现有 Agent</h3>
            <p className="text-xs text-muted-foreground">
              已按名称和岗位自动推荐。人数不足时可由同一位 Agent 兼任多个角色，载入编辑器后可继续自由删改步骤。
            </p>
            <div className="grid gap-2 sm:grid-cols-2">
              {template.roles.map(slot => (
                <label key={slot.key} className="grid gap-1 rounded-md border p-2.5 text-xs font-medium">
                  <span>{slot.role}{slot.managerKey === null ? " · 负责人" : ""}</span>
                  <NativeSelect aria-label={`分配${slot.role}`} className="min-w-0 text-sm"
                    value={assignments[slot.key] ?? ""}
                    onChange={e => setRoleAgent(slot.key, e.target.value)}>
                    <option value="">选择 Agent</option>
                    {agents.map(a => (
                      <option key={a.id} value={a.id}>{a.name}{a.title && a.title !== a.name ? ` · ${a.title}` : ""}</option>
                    ))}
                  </NativeSelect>
                  <span className="font-normal text-muted-foreground">{slot.responsibility}</span>
                </label>
              ))}
            </div>
          </section>
        )}
      </div>
      <footer className="flex items-center justify-between gap-2 border-t pt-3">
        <Button variant="ghost" onClick={onClose}>取消</Button>
        <Button disabled={!agents.length || !allAssigned} onClick={() => onApply(instantiateTeamTemplate(template, assignments))}>
          载入到团队编辑器
        </Button>
      </footer>
    </DialogContent>
  </Dialog>;
}
