export type ApprovalFilter = "pending" | "approved" | "refused" | "expired" | "all";
export const APPROVAL_FILTERS: ApprovalFilter[] = ["pending", "approved", "refused", "expired", "all"];

export interface ApprovalsSearchState {
  filter?: ApprovalFilter;
  q?: string;
}
