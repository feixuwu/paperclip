import { ArrowDown, ArrowLeft, Check, Repeat2, ShieldCheck, Trash2, Undo2 } from "lucide-react";
import { MAX_TEAM_RETURNS, type Agent, type ProjectTeamDraft, type TeamReturnRule } from "@paperclipai/shared";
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
  const checker = team.members.find(m => m.agentId === step.agentId)?.role || "本步执行人";
  const receiver = team.members.find(m => m.agentId === rule.agentId)?.role || "待选成员";
  const invalid = !rule.agentId || rule.agentId === step.agentId;
  const field = "grid min-w-0 gap-1.5 font-medium";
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
      {receiver}先提交材料，{checker}检查后决定走哪条路。两人始终在同一个任务里交接。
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
          {team.members.filter(m=>m.agentId!==step.agentId).map(m=>{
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
    </> : <div className="flex flex-col gap-3 leading-relaxed wrap-anywhere">
      <div className="flex gap-2"><Check className="mt-1 size-4 shrink-0"/><p>{rule.pass}，本步结束。其他并行步骤也完成后才能继续。</p></div>
      <div className="flex gap-2"><Undo2 className="mt-1 size-4 shrink-0"/><p>{rule.condition}，退给{receiver}。{rule.action}</p></div>
    </div>}
    <div className="flex flex-col gap-2 rounded-lg bg-muted/60 p-3 text-sm leading-relaxed wrap-anywhere">
      <p><Repeat2 className="mr-1.5 inline size-4"/>处理后交回{checker}复核。{receiver}有异议，也可以附上证据打回去，要求对方补充说明。</p>
      <p><ShieldCheck className="mr-1.5 inline size-4"/>最多退回 {rule.maxReturns} 次。补证和返修共用次数。最后一次复核仍不通过，系统停止自动派单，交给任务的人工负责人处理。</p>
    </div>
  </>;
}
