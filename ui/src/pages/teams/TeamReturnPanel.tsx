import { ArrowDown, ArrowLeft, Check, GitBranch, Plus, Repeat2, ShieldCheck, Trash2, Undo2 } from "lucide-react";
import {
  MAX_TEAM_RETURNS, type Agent, type ProjectTeamDraft, type TeamReturnAlternateTarget, type TeamReturnRule,
} from "@paperclipai/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

interface Props {
  team: ProjectTeamDraft;
  index: number;
  roster: ReadonlyMap<string,Agent>;
  onBack: () => void;
  onEdit?: () => void;
  onChange?: (rule: TeamReturnRule | undefined, field?: string) => void;
}

export function TeamReturnPanel({team,index,roster,onBack,onEdit,onChange}: Props) {
  const step = team.steps[index];
  const rule = step.returnRule;
  if (!rule) return null;
  const roles = new Map(team.members.map(m => [m.agentId, m.role]));
  const checker = roles.get(step.agentId) || "本步执行人";
  const receiver = roles.get(rule.agentId) || "待选成员";
  const invalid = !rule.agentId || rule.agentId === step.agentId;
  const alternates = rule.alternateTargets ?? [];
  const field = "grid min-w-0 gap-1.5 font-medium";
  const memberCandidates = team.members.filter(m => m.agentId !== step.agentId);

  function updateAlternates(next: TeamReturnAlternateTarget[], fieldName?: string) {
    if (!onChange || !rule) return;
    const { alternateTargets: _old, ...rest } = rule;
    onChange(next.length ? { ...rest, alternateTargets: next } : rest, fieldName);
  }
  function addAlternate() {
    const used = new Set([step.agentId, rule!.agentId, ...alternates.map(a => a.agentId)]);
    const candidate = team.members.find(m => !used.has(m.agentId));
    updateAlternates([
      ...alternates,
      {
        condition: "规则或设计缺陷",
        agentId: candidate?.agentId ?? "",
        action: "核对设计边界并补充修订结论后交回复核。",
      },
    ]);
  }
  function changeAlternate(idx: number, patch: Partial<TeamReturnAlternateTarget>, fieldName?: string) {
    updateAlternates(alternates.map((item, i) => i === idx ? { ...item, ...patch } : item), fieldName);
  }
  function removeAlternate(idx: number) {
    updateAlternates(alternates.filter((_, i) => i !== idx));
  }

  return <>
    <div className="flex items-center justify-between gap-2">
      <Button size="sm" variant="ghost" onClick={onBack}><ArrowLeft/>第 {index+1} 步</Button>
      {onEdit && <Button variant="outline" size="sm" onClick={onEdit}>编辑退回条件</Button>}
      {onChange && <Button variant="ghost" className="text-destructive" size="sm" onClick={() => onChange(undefined)}>
        <Trash2/>移除分支
      </Button>}
    </div>
    <h3 className="text-base font-semibold wrap-anywhere">{step.title || "本步"} · 条件分支</h3>
    <p className="leading-relaxed text-muted-foreground wrap-anywhere">
      {receiver}先提交材料，{checker}检查后决定走哪条路。所有退回与复核都在同一个任务里交接。
    </p>
    {onChange ? <>
      <label className={field}><span className="flex items-center gap-2"><ArrowDown className="size-4"/>什么结果可以继续？</span>
        <Input value={rule.pass} maxLength={60} placeholder="例如，验收通过" onChange={e=>onChange({...rule,pass:e.target.value},"pass")}/>
      </label>
      <label className={field}><span className="flex items-center gap-2"><Undo2 className="size-4"/>什么情况要退回？</span>
        <Input value={rule.condition} maxLength={100} placeholder="例如，出现阻塞问题" onChange={e=>onChange({...rule,condition:e.target.value},"condition")}/>
      </label>
      <label className={field}>由谁提交并处理退回？
        <NativeSelect aria-label="退回给谁" className="min-w-0 text-base md:text-sm" value={rule.agentId}
          onChange={e=>onChange({...rule,agentId:e.target.value})}>
          <option value="">选择另一位成员</option>
          {memberCandidates.map(m=>{
            const name = roster.get(m.agentId)?.name;
            return <option key={m.agentId} value={m.agentId}>{m.role}{name && name !== m.role ? " · " + name : ""}</option>;
          })}
        </NativeSelect>
      </label>
      {invalid && <p className="text-sm text-destructive">提交人和检查人需要分开。请另选一位成员。</p>}
      <label className={field}>退回后要怎么处理？
        <Textarea className="max-h-48 min-h-24 font-normal leading-relaxed" maxLength={800} value={rule.action}
          onChange={e=>onChange({...rule,action:e.target.value},"action")} placeholder="例如，复现问题、修复并提交自测结果。"/>
      </label>
      <label className={field}>最多自动退回几次？
        <NativeSelect aria-label="自动退回上限" className="text-base md:text-sm" value={rule.maxReturns}
          onChange={e=>onChange({...rule,maxReturns:Number(e.target.value)})}>
          {Array.from({length:MAX_TEAM_RETURNS},(_,i)=><option key={i} value={i+1}>{i+1} 次</option>)}
        </NativeSelect>
      </label>
      <section className="flex flex-col gap-2.5 border-t pt-3">
        <div className="flex items-center justify-between gap-2">
          <h4 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <GitBranch className="size-3.5"/>按问题类型分流退回（可选）
          </h4>
          {alternates.length < 5 && memberCandidates.length > alternates.length + 1 && (
            <Button type="button" size="sm" variant="outline" onClick={addAlternate}>
              <Plus className="size-3.5"/>添加分流
            </Button>
          )}
        </div>
        {alternates.map((alt, altIdx) => {
          const usedElsewhere = new Set([step.agentId, rule.agentId, ...alternates.filter((_, i) => i !== altIdx).map(a => a.agentId)]);
          const altInvalid = !alt.agentId || usedElsewhere.has(alt.agentId);
          return <div key={altIdx} className="flex flex-col gap-2 rounded-lg border bg-muted/30 p-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">分流 {altIdx + 1}</span>
              <Button type="button" variant="ghost" size="sm" className="h-6 px-2 text-xs text-destructive"
                onClick={() => removeAlternate(altIdx)}>移除</Button>
            </div>
            <label className="grid gap-1 text-xs font-medium">触发条件
              <Input value={alt.condition} maxLength={100} placeholder="例如，策划规则矛盾或美术资源缺陷"
                onChange={e => changeAlternate(altIdx, { condition: e.target.value }, `alt-${altIdx}-condition`)}/>
            </label>
            <label className="grid gap-1 text-xs font-medium">分流退给谁
              <NativeSelect aria-label={`分流 ${altIdx + 1} 退给谁`} className="min-w-0 text-base md:text-sm"
                value={alt.agentId} onChange={e => changeAlternate(altIdx, { agentId: e.target.value })}>
                <option value="">选择成员</option>
                {memberCandidates.filter(m => !usedElsewhere.has(m.agentId)).map(m => {
                  const name = roster.get(m.agentId)?.name;
                  return <option key={m.agentId} value={m.agentId}>{m.role}{name && name !== m.role ? " · " + name : ""}</option>;
                })}
              </NativeSelect>
            </label>
            {altInvalid && <p className="text-xs text-destructive">请选择与检查人和默认退回人不同的成员。</p>}
            <label className="grid gap-1 text-xs font-medium">处理要求
              <Textarea rows={2} className="min-h-16 font-normal leading-relaxed" maxLength={800} value={alt.action}
                onChange={e => changeAlternate(altIdx, { action: e.target.value }, `alt-${altIdx}-action`)}/>
            </label>
          </div>;
        })}
      </section>
    </> : <div className="flex flex-col gap-3 leading-relaxed wrap-anywhere">
      <div className="flex gap-2"><Check className="mt-1 size-4 shrink-0"/><p>{rule.pass}，本步结束。其他并行步骤也完成后才能继续。</p></div>
      <div className="flex gap-2"><Undo2 className="mt-1 size-4 shrink-0"/><p>{rule.condition}，退给{receiver}。{rule.action}</p></div>
      {alternates.map((alt, i) => (
        <div key={i} className="flex gap-2">
          <GitBranch className="mt-1 size-4 shrink-0 text-muted-foreground"/>
          <p>{alt.condition}，分流退给{roles.get(alt.agentId) || "待选成员"}。{alt.action}</p>
        </div>
      ))}
    </div>}
    <div className="flex flex-col gap-2 rounded-lg bg-muted/60 p-3 text-sm leading-relaxed wrap-anywhere">
      <p><Repeat2 className="mr-1.5 inline size-4"/>处理后交回{checker}复核。{receiver}{alternates.length ? "或被分流的成员" : ""}有异议，也可以附上证据打回去，要求对方补充说明。</p>
      <p><ShieldCheck className="mr-1.5 inline size-4"/>最多退回 {rule.maxReturns} 次。所有分流、补证和返修共用次数。最后一次复核仍不通过，系统停止自动派单，交给任务的人工负责人处理。</p>
    </div>
  </>;
}
