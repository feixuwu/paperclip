import { describe, expect, it } from "vitest";
import type { Approval, IssueThreadInteraction } from "@paperclipai/shared";
import { decisionStep, decisionHistory } from "./step-decisions";

describe("decision milestones", () => {
  const approval: Approval = {
    id: "formal", status: "pending", createdAt: new Date(5), payload: { title: "Review" },
    companyId: "company", type: "request_board_approval", requestedByAgentId: "lead", requestedByUserId: null,
    decidedByUserId: null, decidedAt: null, decisionNote: null, updatedAt: new Date(5),
  };
  const confirmation = {
    id: "confirmation", status: "accepted", kind: "request_confirmation", createdAt: new Date(6), resolvedAt: new Date(12),
  } as IssueThreadInteraction;

  it("shows the accepted handoff while leaving a separate older approval untouched", () => {
    expect(decisionStep("lead", [confirmation], [approval])).toMatchObject({
      id: "confirmation", issueId: "lead", state: "approved", at: new Date(12),
    });
    expect(approval.status).toBe("pending");
  });

  it("uses the date of the decision and never treats withdrawal as consent", () => {
    expect(decisionStep("lead", [confirmation], [{ ...approval, status: "rejected", decidedAt: new Date(18) }]))
      .toMatchObject({ id: "formal", state: "rejected" });
    expect(decisionStep("lead", [], [approval])).toMatchObject({ state: "pending" });
    expect(decisionStep("lead", [], [{ ...approval, status: "cancelled" }])).toBeUndefined();
  });

  it("keeps the approval that started work when a later decision came during execution", () => {
    const later = { ...approval, status: "approved" as const, decidedAt: new Date(25) };
    const children = [
      { createdAt: new Date(1), completedAt: new Date(10) },
      { createdAt: new Date(20), completedAt: new Date(30) },
    ];
    expect(decisionStep("lead", [confirmation], [later], children)?.id).toBe("confirmation");
    expect(decisionHistory("lead", [confirmation], [later]).map(d => d.id)).toEqual(["formal", "confirmation"]);
  });
});
