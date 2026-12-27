import { useQuery } from "@tanstack/react-query";
import { issuesApi } from "@/api/issues";
import { MarkdownBody } from "@/components/MarkdownBody";
import { queryKeys } from "@/lib/queryKeys";
import { inlineGuideBody, type ProjectTaskRow } from "./project-tasks";
import type { Agent, ExactDocumentRevision, IssueDocument } from "@paperclipai/shared";
import type { TaskFlowItem } from "@/lib/project-task-flow";
import { useStepRequests } from "./step-decisions";
import { StepDecisions } from "./StepDecisions";

export function StepDocument({ task, docKey, inline, revision, inspector }: {
  task: ProjectTaskRow; docKey: string; inline?: boolean;
  revision?: string | null;
  inspector?: { agents: ReadonlyMap<string, Agent>; flow: ReadonlyMap<string, TaskFlowItem>; onFollow: (id: string) => void; live: boolean };
}) {
  const key = queryKeys.issues.document(task.id, docKey);
  const query = useQuery<IssueDocument | ExactDocumentRevision>({
    queryKey: revision ? [...key, "revision", revision] : key,
    queryFn: () => revision ? issuesApi.getDocumentRevision(task.id, docKey, revision) : issuesApi.getDocument(task.id, docKey),
    retry: false,
  });
  const doc = query.data;
  const requests = useStepRequests(task.companyId, inspector ? task.id : undefined);
  if (query.isError || (doc && (doc.companyId !== task.companyId || doc.issueId !== task.id || doc.key !== docKey || (revision && doc.id !== revision)))) {
    return <p role="alert" className="text-sm text-destructive">这份文档暂时无法打开。 <button type="button"
      className="underline" onClick={() => void query.refetch()}>重新加载</button></p>;
  }
  if (!doc) return <p role="status" className="text-sm text-muted-foreground">正在读取文档…</p>;
  const interactions = requests.interactions.filter(i => {
    const target = i.kind === "request_confirmation" && i.payload.target;
    return target && target.type === "issue_document" && (target.issueId ?? i.issueId) === task.id &&
      target.key === doc.key && target.revisionId === (revision ?? doc.latestRevisionId);
  });
  return <article className="min-w-0 space-y-4 wrap-anywhere">
    {!inline && <header className="space-y-2">
      <p className="text-sm text-muted-foreground">{task.identifier} · {task.title}</p>
      {"revisionNumber" in doc && <p className="text-sm font-medium">送审版本 · 第 {doc.revisionNumber} 版{!doc.isLatest && "（已有更新版本）"}</p>}
      {!doc.body.trimStart().startsWith("# ") && <h3 className="text-lg font-semibold">{doc.title ?? doc.key}</h3>}
    </header>}
    <MarkdownBody className="step-reading text-sm leading-7" replayContent="work" softBreaks>
      {inline ? inlineGuideBody(doc.body, doc.title) : doc.body}
    </MarkdownBody>
    {inspector && interactions.length > 0 && <StepDecisions task={task} {...inspector}
      requests={{ ...requests, interactions, approvals: [] }} />}
  </article>;
}
