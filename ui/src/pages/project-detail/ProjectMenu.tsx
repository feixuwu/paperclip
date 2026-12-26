import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Project } from "@paperclipai/shared";
import { Check, ChevronDown, Plus, Trash2 } from "lucide-react";
import { describeError } from "@/api/errors";
import { projectsApi } from "@/api/projects";
import { ProjectTile } from "@/components/ProjectTile";
import { QueryErrorState, useQueryView } from "@/components/QueryView";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useDialogActions } from "@/context/DialogContext";
import { useToastActions } from "@/context/ToastContext";
import { companyProjectsQuery } from "@/lib/company-projects-query";
import { queryKeys } from "@/lib/queryKeys";
import { Link, useNavigate } from "@/lib/router";
import { cn, projectRouteRef, projectUrl } from "@/lib/utils";

export function DeleteProjectDialog({ project, onClose, onDeleted }: {
  project: Project;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const { pushToast } = useToastActions();
  const client = useQueryClient();
  const { id, companyId } = project;
  const remove = useMutation({
    mutationFn: () => projectsApi.remove(id, companyId),
    onSuccess: () => {
      client.setQueryData<Project[]>(queryKeys.projects.list(companyId, { includeArchived: true }),
        items => items?.filter(item => item.id !== id));
      for (const ref of new Set([id, projectRouteRef(project)])) {
        void client.invalidateQueries({ queryKey: queryKeys.projects.detail(ref), refetchType: "none" });
      }
      void client.invalidateQueries({ queryKey: queryKeys.projects.all(companyId) });
      void client.invalidateQueries({ queryKey: queryKeys.routines.all(companyId) });
      pushToast({ title: "Project deleted", body: project.name, tone: "success" });
      onDeleted();
    },
  });
  return (
    <AlertDialog open onOpenChange={next => { if (!next && !remove.isPending) onClose(); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="wrap-anywhere">Delete “{project.name}”?</AlertDialogTitle>
          <AlertDialogDescription>
            This permanently deletes the project and its routines, including their schedules.
            Move or delete its tasks first. To keep its history, archive the project in Configuration.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {remove.error && (
          <div className="space-y-2 text-sm">
            <p role="alert" className="text-destructive">{describeError(remove.error).body}</p>
            <div className="flex gap-4">
              <Link className="underline" onClick={onClose} to={`${projectUrl(project)}/issues`}>View tasks</Link>
              <Link className="underline" onClick={onClose} to={`${projectUrl(project)}/configuration`}>Configuration</Link>
            </div>
          </div>
        )}
        <footer className="flex items-center justify-between gap-2">
          <AlertDialogCancel disabled={remove.isPending}>Cancel</AlertDialogCancel>
          <Button variant="destructive" disabled={remove.isPending} onClick={() => remove.mutate()}>
            {remove.isPending ? "Deleting…" : "Delete project"}
          </Button>
        </footer>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function ProjectMenu({ project }: { project: Project }) {
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const { openNewProject } = useDialogActions();
  const navigate = useNavigate();
  const { id, companyId } = project;
  const projects = useQueryView(useQuery({ ...companyProjectsQuery(companyId), enabled: open }));

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button variant="ghost" size="icon-sm" className="h-7" aria-label="Project actions" title="Switch or manage projects">
            <ChevronDown />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-72 p-0">
          {open && (
            <Command label="Switch project">
              <CommandInput placeholder="Search projects…" />
              <CommandList>
                {projects.kind === "error" ? (
                  <QueryErrorState size="inline" error={projects.error} action="load projects" onRetry={projects.retry} />
                ) : projects.data ? (
                  <>
                    <CommandEmpty>No matching projects.</CommandEmpty>
                    {projects.data.map(item => (
                      <CommandItem key={item.id} value={item.id} keywords={[item.name]}
                        aria-current={item.id === id ? "page" : undefined}
                        className={cn(item.id === id && "bg-muted font-medium")}
                        onSelect={() => {
                          setOpen(false);
                          if (item.id !== id) navigate(`${projectUrl(item)}/issues`);
                        }}>
                        <ProjectTile size="xs" color={item.color} icon={item.icon} />
                        <span className="flex-1 truncate">{item.name}</span>
                        {item.id === id && <Check className="size-4" />}
                      </CommandItem>
                    ))}
                  </>
                ) : <p role="status" className="p-3 text-sm text-muted-foreground">Loading projects…</p>}
              </CommandList>
            </Command>
          )}
          <div className="border-t p-1">
            <Button size="sm" variant="ghost" className="w-full justify-start" onClick={() => { setOpen(false); openNewProject(); }}>
              <Plus /> Create project
            </Button>
            <Button size="sm" variant="ghost" className="w-full justify-start text-destructive hover:text-destructive"
              onClick={() => { setOpen(false); setConfirm(true); }}>
              <Trash2 /> Delete project
            </Button>
          </div>
        </PopoverContent>
      </Popover>
      {confirm && <DeleteProjectDialog project={project} onClose={() => setConfirm(false)}
        onDeleted={() => navigate("/projects", { replace: true })} />}
    </>
  );
}
