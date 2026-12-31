---
title: Goals and Projects
summary: Goal hierarchy and project management
---

Goals define the "why" and projects define the "what" for organizing work.

## Goals

Goals form a hierarchy: company goals break down into team goals, which break down into agent-level goals.

### List Goals

```
GET /api/companies/{companyId}/goals
```

### Get Goal

```
GET /api/goals/{goalId}
```

### Create Goal

```
POST /api/companies/{companyId}/goals
{
  "title": "Launch MVP by Q1",
  "description": "Ship minimum viable product",
  "level": "company",
  "status": "active"
}
```

### Update Goal

```
PATCH /api/goals/{goalId}
{
  "status": "achieved",
  "description": "Updated description"
}
```

Valid status values: `planned`, `active`, `achieved`, `cancelled`.

## Projects

Projects group related issues toward a deliverable. They can be linked to goals and have workspaces (repository/directory configurations).

### Reusable project teams

Board users can associate a project with a team in the same company by passing
`teamId` on project creation or update. Set it to `null` to unassign the project.
This does not move past work, grant access or change agent configuration.

| Endpoint | Behavior |
| --- | --- |
| `GET /api/companies/{companyId}/project-teams` | Lists the teams and a `canEdit` flag. |
| `POST /api/companies/{companyId}/project-teams` | Creates a team with `name`, `purpose`, `leadAgentId`, `members` and `steps`. |
| `PATCH /api/companies/{companyId}/project-teams/{id}` | Accepts `{revision, team}`. A stale revision returns 409. |
| `DELETE /api/companies/{companyId}/project-teams/{id}` | Requires all projects, including archived ones, to be unassigned first. |
| `POST /api/companies/{companyId}/projects/{projectId}/team-work` | Starts a reviewed plan with `teamId`, `revision`, a fresh UUID `requestId`, `title`, `brief` and `mode`. Reuse the request ID on retry. Returns `tasks`, `warnings` and, for two-phase teams, `reviewId`. |
| `GET /api/companies/{companyId}/projects/{projectId}/team-work/reviews` | Lists the signed-in initiator's ideas, current rounds, delivery files, readiness and decision history for this project. |
| `POST /api/companies/{companyId}/projects/{projectId}/team-work/reviews/{reviewId}` | Accepts `roundId`, `evidence`, `decision` and `feedback` from that initiator. Returns the next tasks and any wakeup warnings. |

Team edits require a board user with agent creation permission or an administrator.
Each member has `agentId`, `role`, `responsibility` and `managerId`. Only the
lead has a null manager. Each step has `title`, `agentId`, `instruction` and
`parallel`. Parallel steps join the previous step's group. The first step
starts a new group. Launch checks project visibility and task assignment
permissions for both parties. In a single phase, mode `ordered` creates the entire dependency
graph before waking its first group. Mode `coordinated` assigns the plan to
the lead when no return rules exist. With rules, it creates the graph and
starts with the lead. If the plan lacks a standalone opening lead step,
the server adds a kickoff task as a prerequisite of the first group.

A step may include one `returnRule` with a `condition` (when to return),
`pass` (when to proceed), `agentId` (a different team member who submits
and handles returns), `action` (response instructions), `maxReturns`
(an integer from 1 through 10), and optional `alternateTargets` (up to 5
additional `{ condition, agentId, action }` routes for multi-target triage).
The step's own `agentId` is its reviewer.
The task retains the launch-time rule in `executionState.teamReview`.
The submitter enters `in_review` and the reviewer records a decision with
a comment via the ordinary task update endpoint. When a `returnRule` step has
upstream prerequisites, completing all prerequisites automatically promotes the
task directly from `blocked` to `in_review` and wakes the reviewer without a
redundant courier turn by the submitter. Approval completes the
step. Requesting changes transfers it to the default submitter, or to one of
the pre-authorized `alternateTargets` when the reviewer specifies that target's
`assigneeAgentId` in the same PATCH request. Within a return round, an active
alternate target may relay the task (`status: "in_progress"` with a comment and
another authorized target's `assigneeAgentId`, such as the default implementer)
without consuming an extra return count, or resubmit (`in_review`) back to the
reviewer. A further rejection
after `maxReturns` automatic returns escalates to the responsible human.
The native review policy counts this last decision, so its `maxReviewRounds`
is one greater than `maxReturns`.

Teams may also set `ssotPaths` (up to 12 repository-relative file paths such as
`docs/GDD.md`) so launched briefs instruct agents to maintain those canonical
files in place and keep scratch artifacts under `.paperclip-tmp/`, and
`verificationChecks` (up to 8 `{ name, command?, criteria, required? }` gates)
so tasks include explicit automated build, asset compliance, and smoke redlines.
Required command-based checks run automatically on the server in the issue's
bound local workspace before an agent advances a verified review or delivery
step to `in_review` or `done` (customizable per step via `runVerification`),
stamping `verifiedBy: "server"` results onto `executionState` and rejecting
non-zero exits with 422.
Each step may additionally set `workspaceMode` (`inherit` | `shared` | `isolated`)
to request an isolated Git worktree execution workspace for parallel coding or
asset steps (falling back with a warning if the project has no bound workspace).

#### Human review of milestones, prototypes and finished products

Set `endsPrototype: true` (prototype gate) and/or `gateLabel` (custom milestone
gates such as `概念立项`, `垂直切片`, up to 8 total) on the final step of
complete stage groups, with at least one group remaining after each gate. Both
modes create tasks only for the current phase. The initiator supplies the idea
as the launch brief.
The final delivery step of a phase may attach a `team-delivery` issue document
containing JSON (`previewUrl`, `summary`, `playtestGuide`, `highlights`,
`checkResults`) so `GET .../team-work/reviews` surfaces the preview link,
playtest guide, and automated check results directly in the acceptance UI.
An existing completed launch can enter prototype review without new tasks
by reusing its request ID and adding `existingPrototype` with the final
`taskId` and an optional HTTP(S) `previewUrl`. This requires the same project,
team and initiator. An agent or a board API key cannot make these decisions.

When `ready` is true, send the current `round.id` as `roundId` and the returned
`evidence` with the decision. Use `return` with nonempty feedback to repeat
only the current phase; optionally pass `restartFromStep` (a 0-based non-parallel
step index within the current phase) for a directed iteration that keeps earlier
steps' conclusions and starts directly from that step group. Use `approve` with
feedback or an empty string to advance to the next milestone/production phase
or to mark the finished product ready for release. The latter creates no tasks
and never publishes the product. Every new round uses the team revision saved
with the idea unless `useLatestTeamRevision: true` is passed to explicitly
adopt the team's latest saved revision. Stale evidence, an already processed
round or incomplete work returns 409. Read the latest delivery before retrying.

### List Projects

```
GET /api/companies/{companyId}/projects
```

### Get Project

```
GET /api/projects/{projectId}
```

Returns project details including workspaces.

### Create Project

```
POST /api/companies/{companyId}/projects
{
  "name": "Auth System",
  "description": "End-to-end authentication",
  "goalIds": ["{goalId}"],
  "status": "planned",
  "workspace": {
    "name": "auth-repo",
    "cwd": "/path/to/workspace",
    "repoUrl": "https://github.com/org/repo",
    "repoRef": "main",
    "isPrimary": true
  }
}
```

Notes:

- `environmentId` optionally selects the project's workspace storage: the storage
  that this environment uses. When omitted, storage follows the creator's effective
  default environment. If that default is unavailable and only one storage owner is
  available, the project uses that owner. The project does not save the environment,
  and it does not change where runs execute.
- `expectedStorageProviderPluginId` optionally guards the observed storage owner.
  Use `GET /api/companies/{companyId}/project-environments` to discover compatible
  groups and the creator's default. Unknown or changed storage is rejected.
- `workspace` is optional. If present, the project is created and seeded with that workspace.
- A workspace must include at least one of `cwd` or `repoUrl`.
- For repo-only projects, omit `cwd` and provide `repoUrl`.

### Update Project

```
PATCH /api/projects/{projectId}
{
  "status": "in_progress"
}
```

Workspace storage is fixed at creation. A change of
`executionWorkspacePolicy.storageProviderPluginId` returns `409`
(`project_storage_locked`). Runs use the agent's environment, not a project setting.

When `env` contains a variable that an active plugin environment sets on its
own tasks (`protectedEnvironmentKeys`), create and update still save it. The
response then includes `configurationWarnings` entries with code
`protected_environment_variable`, a `field` such as `env.KEY`, and a `message`
that names those environments. Agents that run there may see the environment's
value instead.

## Project Workspaces

Workspaces link a project to a repository and directory:

```
POST /api/projects/{projectId}/workspaces
{
  "name": "auth-repo",
  "cwd": "/path/to/workspace",
  "repoUrl": "https://github.com/org/repo",
  "repoRef": "main",
  "isPrimary": true
}
```

Agents use the primary workspace to determine their working directory for project-scoped tasks.

### Manage Workspaces

```
GET /api/projects/{projectId}/workspaces
PATCH /api/projects/{projectId}/workspaces/{workspaceId}
DELETE /api/projects/{projectId}/workspaces/{workspaceId}
```
