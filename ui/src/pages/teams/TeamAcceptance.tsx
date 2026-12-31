import { Fragment, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Check, CheckCircle2, Download, FileText, Flag, Gamepad2, Lightbulb, Play, RotateCcw, ShieldAlert, ShieldCheck } from "lucide-react";
import type { Project, TeamPhaseDecision, TeamPhaseDefinition, TeamPhaseReview, TeamPhaseRound } from "@paperclipai/shared";
import { authApi } from "@/api/auth";
import { describeError } from "@/api/errors";
import { projectTeamsApi, teamReviewsKey } from "@/api/projectTeams";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useToastActions } from "@/context/ToastContext";
import { queryKeys } from "@/lib/queryKeys";
import { Link, useNavigate, useSearchParams } from "@/lib/router";
import { cn, projectUrl } from "@/lib/utils";

export function HumanStages({active, phases}:{active:number; phases?: TeamPhaseDefinition[]}) {
  const items = phases && phases.length >= 2
    ? [
        {label:"提出创意",Icon:Lightbulb},
        ...phases.map(p => ({
          label: p.isFinal ? "发布前验收" : p.phase === "prototype" ? "原型验收" : `${p.label}验收`,
          Icon: p.phase === "prototype" ? Gamepad2 : Flag,
        })),
      ]
    : [{label:"提出创意",Icon:Lightbulb},{label:"原型验收",Icon:Gamepad2},{label:"发布前验收",Icon:Flag}];
  return <ol aria-label="需要你参与的环节" className="flex min-w-0 flex-wrap items-center gap-2 sm:gap-3">
    {items.map(({label,Icon},i)=><Fragment key={`${i}-${label}`}>
      {i>0 && <li aria-hidden className={cn("min-w-1 flex-1 border-t",active>=i && "border-(--status-task-icon-done)")}/>}
      <li aria-current={active===i ? "step":undefined} className={cn(
        "flex items-center gap-1.5 text-xs font-medium sm:gap-2 sm:text-sm",
        i>active && "text-muted-foreground",i===active && "text-(--status-task-icon-in_progress)")}>
        <span className={cn("flex size-6 shrink-0 items-center justify-center rounded-full bg-muted sm:size-7",
          i===active && "ring-1 ring-current",i<active && "text-(--status-task-icon-done)")}>
          {i<active ? <Check className="size-4"/> : <Icon className="size-4"/>}
        </span>
        {label}
      </li>
    </Fragment>)}
  </ol>;
}

function phaseName(round: Pick<TeamPhaseRound, "phase" | "phaseLabel">) {
  return round.phaseLabel ?? (round.phase === "prototype" ? "原型" : round.phase === "production" ? "正式产品" : "阶段");
}

function stageLabel(round: TeamPhaseRound) {
  return phaseName(round) + " · 第 " + round.number + " 轮"
    + (round.startStep ? `（第 ${round.startStep + 1} 步起）` : "");
}

function ReviewActions({review,project,close}:{
  review:TeamPhaseReview; project:Project; close:()=>void;
}) {
  const {round} = review;
  const prototype = round.phase==="prototype";
  const finalPhase = round.phase==="production";
  const currentLabel = review.phaseLabel ?? phaseName(round);
  const currentPhaseIndex = review.phaseIndex ?? round.phaseIndex ?? (prototype ? 0 : (review.phases?.length ?? 2) - 1);
  const nextPhase = review.phases?.[currentPhaseIndex + 1];
  const restartOptions = (review.phaseSteps ?? []).filter(step=>step.index > 0 && !step.parallel);
  const [feedback,setFeedback] = useState(round.feedback ?? "");
  const [returnScope,setReturnScope] = useState<"full"|"directed">("full");
  const [restartFromStep,setRestartFromStep] = useState<number>(restartOptions[0]?.index ?? 0);
  const [useLatestTeamRevision,setUseLatestTeamRevision] = useState(false);
  const [snapshot,setSnapshot] = useState(review.evidence);
  const client = useQueryClient();
  const navigate = useNavigate();
  const {pushToast} = useToastActions();
  const directedStep = !useLatestTeamRevision && returnScope === "directed" && restartOptions.some(s=>s.index === restartFromStep)
    ? restartFromStep : undefined;
  const decision = useMutation({
    mutationFn:(value:TeamPhaseDecision["decision"])=>projectTeamsApi.decide(project.companyId,project.id,review.id,{
      roundId:round.id,evidence:snapshot,feedback:feedback.trim(),decision:value,
      ...(value === "return" && directedStep ? {restartFromStep:directedStep} : {}),
      ...(useLatestTeamRevision && !(value === "approve" && finalPhase) ? {useLatestTeamRevision:true} : {}),
    }),
    onSuccess:async (result,choice)=>{
      close();
      await Promise.all([
        client.invalidateQueries({queryKey:teamReviewsKey(project.companyId,project.id)}),
        client.invalidateQueries({queryKey:queryKeys.issues.list(project.companyId)}),
      ]);
      const task = result.tasks[0];
      const title = !task ? "发布前验收已通过，尚未对外发布"
        : choice === "approve" ? (nextPhase && !nextPhase.isFinal ? `「${nextPhase.label}」阶段已开始` : "正式制作已开始")
        : directedStep ? `已启动定向迭代（从第 ${directedStep + 1} 步起步）`
        : prototype ? "已按你的意见重新启动原型设计"
        : finalPhase ? "已退回正式制作，前置验收仍然有效"
        : `已按你的意见重做「${currentLabel}」`;
      pushToast({title,body:result.warnings.join(" ") || review.title,tone:result.warnings.length?"error":"success"});
      if (task) navigate(`${projectUrl(project)}/issues?view=flow&review=${review.id}&task=${task.id}&follow=1`);
    },
    onError:()=>void client.invalidateQueries({queryKey:teamReviewsKey(project.companyId,project.id)}),
  });
  const busy = decision.isPending;
  const stale = snapshot !== review.evidence;
  const selectedStep = restartOptions.find(s=>s.index === restartFromStep);
  const nextLabel = nextPhase ? (nextPhase.isFinal ? "正式制作" : `「${nextPhase.label}」`) : "正式制作";
  const dialogTitle = prototype
    ? "你对这个原型满意吗？"
    : finalPhase ? "这个版本达到发布要求了吗？" : `「${currentLabel}」达到预期了吗？`;
  return <Dialog open onOpenChange={open=>{if(!busy&&!open)close();}}>
    <DialogContent className="flex max-h-(--sz-calc-18) flex-col sm:max-w-xl" aria-describedby={undefined}
      onInteractOutside={e=>e.preventDefault()}>
      <DialogHeader><DialogTitle>{dialogTitle}</DialogTitle></DialogHeader>
      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-1 text-sm">
        <p className="leading-relaxed wrap-anywhere">{review.title} · {stageLabel(round)}</p>
        <Deliverables review={review}/>
        <DeliveryChecklist review={review}/>
        <label className="grid gap-2 font-medium">你的意见（退回时必填）
          <Textarea aria-label="验收意见" autoFocus className="min-h-28 font-normal leading-relaxed"
            value={feedback} disabled={busy} maxLength={6000} onChange={e=>setFeedback(e.target.value)}
            placeholder={prototype ? "哪一刻让你不想再玩？你希望下一版保留什么、推翻什么？" : "哪里还没达到预期？请写下需要修改的地方和你期望的结果。"}/>
        </label>
        {review.canUpgradeTeamRevision && review.latestTeamRevision && (
          <label className="flex items-start gap-2 rounded-lg border bg-muted/40 p-2.5 text-xs leading-relaxed">
            <input type="checkbox" className="mt-0.5" checked={useLatestTeamRevision} disabled={busy}
              aria-label="升级到团队最新流程"
              onChange={e => {
                setUseLatestTeamRevision(e.target.checked);
                if (e.target.checked) setReturnScope("full");
              }}/>
            <span>
              <strong className="font-medium text-foreground">
                下一轮升级到团队最新流程（第 {review.teamRevision} 版 → 第 {review.latestTeamRevision} 版）
              </strong>
              <span className="block text-muted-foreground">勾选后，下一轮/下一阶段将按最新保存的团队分工与步骤创建任务（升级时默认从目标阶段第 1 步开始）。</span>
            </span>
          </label>
        )}
        {restartOptions.length > 0 && !useLatestTeamRevision && <div className="grid gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium">退回范围</span>
            <div role="group" aria-label="退回范围" className="flex flex-wrap gap-1">
              <Button type="button" size="sm" variant={returnScope==="full"?"secondary":"outline"} disabled={busy}
                aria-pressed={returnScope==="full"} onClick={()=>setReturnScope("full")}>
                推翻重做（从第 1 步）
              </Button>
              <Button type="button" size="sm" variant={returnScope==="directed"?"secondary":"outline"} disabled={busy}
                aria-pressed={returnScope==="directed"} onClick={()=>{
                  setReturnScope("directed");
                  if (!restartOptions.some(s=>s.index === restartFromStep)) setRestartFromStep(restartOptions[0]!.index);
                }}>
                定向迭代（跳过前期步骤）
              </Button>
            </div>
          </div>
          {returnScope==="directed" && <label className="grid gap-1.5 text-xs font-medium text-muted-foreground">
            从哪一步开始修订
            <NativeSelect aria-label="定向迭代起始步骤" className="text-base text-foreground md:text-sm"
              value={restartFromStep} disabled={busy} onChange={e=>setRestartFromStep(Number(e.target.value))}>
              {restartOptions.map(step=><option key={step.index} value={step.index}>
                第 {step.index + 1} 步 · {step.title}{step.role ? `（${step.role}）` : ""}
              </option>)}
            </NativeSelect>
          </label>}
        </div>}
        <div className="flex flex-col gap-2 rounded-lg bg-muted/60 p-3 leading-relaxed">
          <p><RotateCcw className="mr-1.5 inline size-4"/>{!useLatestTeamRevision && returnScope==="directed" && selectedStep
            ? `定向迭代会保留前 ${selectedStep.index} 步的既有结论，直接从第 ${selectedStep.index + 1} 步「${selectedStep.title}」起步修订，完成后再请你验收。`
            : prototype
            ? "退回后，团队会带着创意和你的意见，从方案开始重做原型，完成后再请你验收。"
            : finalPhase
            ? "退回后，只重做正式制作和测试。之前通过的阶段会保留。"
            : `退回后，只重做「${currentLabel}」阶段。之前已通过的阶段会保留。`}</p>
          <p><ArrowRight className="mr-1.5 inline size-4"/>{finalPhase
            ? "通过后会记为可以发布。系统不会自动上传或对外发布。"
            : `通过后，团队才会进入${nextLabel}。后续节点仍需你亲自验收。`}</p>
        </div>
        {review.deliverySummary?.checkResults?.some(r => r.status === "fail") && (
          <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 p-2.5 text-xs text-destructive">
            本轮存在未通过的自动化门禁，请核对上方失败项并确认风险后再决定是否放行。
          </p>
        )}
        {decision.error && <p role="alert" className="text-destructive">{describeError(decision.error).body}</p>}
        {stale && <div role="alert" className="space-y-2">
          <p>交付材料有更新，请重新查看。你写的意见已保留。</p>
          <Button variant="outline" size="sm" onClick={()=>{setSnapshot(review.evidence);decision.reset();}}>已核对新版</Button>
        </div>}
      </div>
      <footer className="flex flex-wrap items-center justify-between gap-2">
        <Button variant="ghost" disabled={busy} onClick={close}>取消</Button>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" disabled={stale||busy||!feedback.trim()} onClick={()=>decision.mutate("return")}>
            {!useLatestTeamRevision && returnScope==="directed" ? "退回定向迭代"
              : prototype ? "退回重做原型" : finalPhase ? "退回正式制作" : `退回「${currentLabel}」`}
          </Button>
          <Button disabled={stale||busy} onClick={()=>decision.mutate("approve")}>
            {finalPhase ? "通过发布前验收" : `通过，开始${nextLabel}`}
          </Button>
        </div>
      </footer>
    </DialogContent>
  </Dialog>;
}

function Deliverables({review}:{review:TeamPhaseReview}) {
  const {round,files} = review;
  const htmlFile = files.find(f=>/\.html?$/i.test(f.name));
  const mediaFile = files.find(f=>/\.(mp4|webm|png|jpe?g|webp|gif)$/i.test(f.name));
  const main = htmlFile ?? files[0];
  return <div className="flex flex-wrap items-center gap-2">
    {round.previewUrl && <Button size="sm" variant="outline" asChild>
      <a href={round.previewUrl} target="_blank" rel="noopener noreferrer"><Play/>打开试玩</a>
    </Button>}
    {mediaFile && <Button size="sm" variant="outline" asChild>
      <a href={`/api/attachments/${mediaFile.id}/content`} target="_blank" rel="noopener noreferrer"><Play/>查看演示</a>
    </Button>}
    {main && <Button size="sm" variant="outline" asChild>
      <a href={`/api/attachments/${main.id}/content?download=1`} title={main.name} download><Download/>下载{round.phase==="prototype"?"原型":"交付文件"}</a>
    </Button>}
    {files.length > 1 && <details className="min-w-0">
      <summary className="cursor-pointer text-sm">全部附件（{files.length}）</summary>
      {files.map(file=><a className="block py-1 text-sm underline wrap-anywhere" key={file.id} download
        href={`/api/attachments/${file.id}/content?download=1`}>{file.name}</a>)}
    </details>}
  </div>;
}

function DeliveryChecklist({review}:{review:TeamPhaseReview}) {
  const summary = review.deliverySummary;
  const checks = review.verificationChecks ?? [];
  if (!summary && !checks.length) return null;
  const resultsByName = new Map((summary?.checkResults ?? []).map(r => [r.name, r]));
  const extraResults = (summary?.checkResults ?? []).filter(r => !checks.some(c => c.name === r.name));
  const statusBadge = (status?: "pass" | "fail" | "skip", verifiedBy?: "server" | "agent") => {
    const prefix = verifiedBy === "server" ? "系统实测" : verifiedBy === "agent" ? "Agent 自报" : "";
    if (status === "pass") return <span className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-(--status-task-icon-done)"><CheckCircle2 className="size-3"/>{prefix ? `${prefix}通过` : "通过"}</span>;
    if (status === "fail") return <span className="inline-flex items-center gap-1 rounded bg-destructive/10 px-1.5 py-0.5 text-[11px] font-medium text-destructive"><ShieldAlert className="size-3"/>{prefix ? `${prefix}未通过` : "未通过"}</span>;
    if (status === "skip") return <span className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">已跳过</span>;
    return <span className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">待核对</span>;
  };
  return <section aria-label="交付摘要与门禁核对" className="space-y-2.5 rounded-lg border bg-muted/30 p-3 text-xs leading-relaxed">
    {summary?.summary && <p className="text-sm leading-relaxed text-foreground wrap-anywhere">{summary.summary}</p>}
    {!!summary?.highlights?.length && (
      <ul className="list-disc space-y-1 pl-4 text-muted-foreground">
        {summary.highlights.map((item, i) => <li key={i} className="wrap-anywhere">{item}</li>)}
      </ul>
    )}
    {summary?.playtestGuide && (
      <div className="rounded-md bg-card p-2.5">
        <strong className="mb-1 block font-medium text-foreground">快速试玩指引</strong>
        <p className="whitespace-pre-line text-muted-foreground wrap-anywhere">{summary.playtestGuide}</p>
      </div>
    )}
    {(checks.length > 0 || extraResults.length > 0) && (
      <div className="space-y-1.5">
        <strong className="flex items-center gap-1.5 font-medium text-foreground">
          <ShieldCheck className="size-3.5"/>自动化门禁与自检结果
        </strong>
        <ul className="space-y-1">
          {checks.map(check => {
            const res = resultsByName.get(check.name);
            return <li key={check.name} className="flex flex-wrap items-start justify-between gap-2 rounded bg-card px-2 py-1.5">
              <span className="min-w-0 flex-1 wrap-anywhere">
                <strong className="font-medium text-foreground">{check.name}</strong>
                {check.required === false && <span className="ml-1 text-muted-foreground">（建议）</span>}
                <span className="block text-muted-foreground">{res?.detail ?? check.criteria}</span>
              </span>
              {statusBadge(res?.status, res?.verifiedBy)}
            </li>;
          })}
          {extraResults.map(res => (
            <li key={res.name} className="flex flex-wrap items-start justify-between gap-2 rounded bg-card px-2 py-1.5">
              <span className="min-w-0 flex-1 wrap-anywhere">
                <strong className="font-medium text-foreground">{res.name}</strong>
                {res.detail && <span className="block text-muted-foreground">{res.detail}</span>}
              </span>
              {statusBadge(res.status, res.verifiedBy)}
            </li>
          ))}
        </ul>
      </div>
    )}
  </section>;
}

export function TeamAcceptance({project}:{project:Project}) {
  const [params,setParams] = useSearchParams();
  const [examining,setExamining] = useState<string>();
  const session = useQuery({queryKey:queryKeys.auth.session,queryFn:()=>authApi.getSession()});
  const owner = session.data?.user?.id ?? session.data?.session.userId;
  const reviews = useQuery({
    queryKey:[...teamReviewsKey(project.companyId,project.id),owner],
    queryFn:()=>projectTeamsApi.reviews(project.companyId,project.id),
    enabled:Boolean(owner),
    refetchInterval:q=>q.state.data?.some(r=>!r.ready && !r.missing && !r.round.decision) ? 12000 : false,
  });
  const error = session.error ?? reviews.error;
  const list = reviews.data ?? [];
  const review = list.find(r=>r.id===params.get("review")) ?? list.find(r=>r.ready) ?? list[0];
  if (!review) return error ? <p role="alert" className="text-sm text-destructive">读取验收进度失败。{describeError(error).body}
    <button className="ml-2 underline" onClick={()=>void (owner?reviews.refetch():session.refetch())}>重试</button></p> : null;
  const {round,history,ready} = review;
  const prototype = round.phase==="prototype";
  const finalPhase = round.phase==="production";
  const currentLabel = review.phaseLabel ?? phaseName(round);
  const currentPhaseIndex = review.phaseIndex ?? round.phaseIndex ?? (prototype ? 0 : (review.phases?.length ?? 2) - 1);
  const totalPhases = review.phases?.length ?? 2;
  const accepted = round.decision==="approve";
  const last = history.at(-1);
  const taskPath = (r: TeamPhaseRound) =>
    `${projectUrl(project)}/issues?view=flow&review=${review.id}&task=${r.tasks.at(-1)!.id}`;
  const status = accepted ? "发布前验收已通过，尚未发布" : review.missing ? "有任务已移出项目，请核对后再验收" : ready
    ? prototype ? "原型已交付，等你验收" : finalPhase ? "正式产品已交付，等你做发布前验收" : `「${currentLabel}」已交付，等你验收`
    : `${prototype?"原型制作中":finalPhase?"正式制作中":`「${currentLabel}」进行中`} · 已完成 ${review.completed} / ${round.tasks.length} 步`;
  return <section aria-label="人工验收" className="flex flex-col gap-3 rounded-xl border bg-card p-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="w-full max-w-2xl"><HumanStages active={accepted ? totalPhases + 1 : currentPhaseIndex + 1} phases={review.phases}/></div>
      {list.length>1 && <NativeSelect className="w-auto max-w-full text-base md:text-sm" value={review.id} aria-label="切换创意"
        onChange={e=>{const next = new URLSearchParams(params);next.set("review",e.target.value);setParams(next,{preventScrollReset:true});}}>
        {list.map(item=><option value={item.id} key={item.id}>{item.title}{item.ready?" · 等你验收":""}</option>)}
      </NativeSelect>}
    </div>
    <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-3">
      <div className="min-w-0 space-y-1">
        <h3 className="text-base font-semibold">{status}</h3>
        <p className="text-xs text-muted-foreground wrap-anywhere">
          {review.title} · {stageLabel(round)}
          {review.canUpgradeTeamRevision && review.latestTeamRevision ? ` · 团队有新版本（第 ${review.latestTeamRevision} 版）` : ""}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {(ready || accepted) && <Deliverables review={review}/>}
        <Button size="sm" variant="ghost" asChild><Link to={taskPath(round)}><FileText/>查看交付步骤</Link></Button>
        {ready && <Button size="sm" disabled={!!project.archivedAt||!!project.pausedAt} onClick={()=>setExamining(round.id)}>
          {prototype?"验收原型":finalPhase?"发布前验收":`验收「${currentLabel}」`}
        </Button>}
      </div>
    </div>
    {last?.feedback && !accepted && <p className="line-clamp-2 text-sm leading-relaxed wrap-anywhere">
      {last.decision==="return"?"上次退回意见":`${phaseName(last)}验收意见`} · {last.feedback}
    </p>}
    {(ready || accepted) && <DeliveryChecklist review={review}/>}
    <details className="text-sm">
      <summary className="w-fit cursor-pointer text-muted-foreground">创意与验收记录{history.length>0 && `（${history.length+(accepted?1:0)}）`}</summary>
      <div className="mt-3 space-y-3">
        <p className="whitespace-pre-line leading-relaxed wrap-anywhere">{review.idea}</p>
        {[...history,...(accepted?[round]:[])].map(r=><div className="space-y-1 border-t pt-2" key={r.id}>
          <Link className="font-medium underline" to={taskPath(r)}>{stageLabel(r)} · {r.decision==="approve"?"通过":"退回"}</Link>
          {r.decidedAt && <span className="ml-2 text-xs text-muted-foreground">{new Date(r.decidedAt).toLocaleString("zh-CN")}</span>}
          <p className="whitespace-pre-line wrap-anywhere">{r.feedback}</p>
          {r.files?.map(f=><a className="mr-2 inline-block text-xs underline" key={f.id} href={`/api/attachments/${f.id}/content?download=1`} download>{f.name}</a>)}
        </div>)}
      </div>
    </details>
    {error && <p role="alert" className="text-sm text-destructive">刷新验收记录失败。{describeError(error).body}</p>}
    {examining===round.id && ready && <ReviewActions review={review} project={project} close={()=>setExamining(undefined)}/>}
  </section>;
}
