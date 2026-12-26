import { useQuery } from "@tanstack/react-query";
import { issuesApi } from "@/api/issues";
import { MarkdownBody } from "@/components/MarkdownBody";
import { queryKeys } from "@/lib/queryKeys";
import type { ProjectTaskRow } from "./project-tasks";

export function StepDocument({ task, docKey, inline }: {
  task: ProjectTaskRow; docKey: string; inline?: boolean;
}) {
  const query = useQuery({
    queryKey: queryKeys.issues.document(task.id, docKey),
    queryFn: () => issuesApi.getDocument(task.id, docKey),
    retry: false,
  });
  const doc = query.data;
  if (query.isError || (doc && (doc.companyId !== task.companyId || doc.issueId !== task.id || doc.key !== docKey))) {
    return <p role="alert" className="text-sm text-destructive">这份文档暂时无法打开。 <button type="button"
      className="underline" onClick={() => void query.refetch()}>重新加载</button></p>;
  }
  if (!doc) return <p role="status" className="text-sm text-muted-foreground">正在读取文档…</p>;
  return <article className="min-w-0 space-y-4 wrap-anywhere">
    {!inline && <header className="space-y-2">
      <p className="text-sm text-muted-foreground">{task.identifier} · {task.title}</p>
      {!doc.body.trimStart().startsWith("# ") && <h3 className="text-lg font-semibold">{doc.title ?? doc.key}</h3>}
    </header>}
    <MarkdownBody className="step-reading text-sm leading-7" replayContent="work" softBreaks>{doc.body}</MarkdownBody>
  </article>;
}
