import { queryOptions } from "@tanstack/react-query";
import type { ProjectTeam, ProjectTeamDraft, StartTeamWork, TeamPhaseDecision, TeamPhaseReview, TeamWorkResult } from "@paperclipai/shared";
import { api } from "./client";

const base = (companyId: string) => `/companies/${companyId}/project-teams`;
export const projectTeamsApi = {
  list: (companyId: string) => api.get<{ teams: ProjectTeam[]; canEdit: boolean }>(base(companyId)),
  create: (companyId: string, data: ProjectTeamDraft) => api.post<ProjectTeam>(base(companyId), data),
  update: (companyId: string, current: ProjectTeam, team: ProjectTeamDraft) =>
    api.patch<ProjectTeam>(`${base(companyId)}/${current.id}`, { revision: current.revision, team }),
  remove: (companyId: string, id: string) => api.delete<{ ok: boolean }>(`${base(companyId)}/${id}`),
  start: (companyId: string, projectId: string, data: StartTeamWork) =>
    api.post<TeamWorkResult>(`/companies/${companyId}/projects/${projectId}/team-work`, data),
  reviews: (companyId:string, projectId:string) =>
    api.get<TeamPhaseReview[]>(`/companies/${companyId}/projects/${projectId}/team-work/reviews`),
  decide: (companyId:string, projectId:string, reviewId:string, data:TeamPhaseDecision) =>
    api.post<TeamWorkResult>(`/companies/${companyId}/projects/${projectId}/team-work/reviews/${reviewId}`, data),
};
export const teamReviewsKey = (companyId:string,projectId:string) => ["team-reviews",companyId,projectId] as const;
export function projectTeamsQuery(companyId: string) {
  return queryOptions({
    queryKey: ["project-teams", companyId],
    queryFn: () => projectTeamsApi.list(companyId),
    enabled: Boolean(companyId),
  });
}
