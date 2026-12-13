import type { FactoryRunStatus, FactoryStageRunStatus } from "@t3tools/contracts";

export type FactoryBadgeVariant =
  | "secondary"
  | "info"
  | "warning"
  | "success"
  | "error"
  | "outline";

export const factoryStatusVariant = (
  status: FactoryRunStatus | FactoryStageRunStatus,
): FactoryBadgeVariant => {
  switch (status) {
    case "running":
    case "dispatching":
      return "info";
    case "waiting_gate":
    case "blocked":
      return "warning";
    case "succeeded":
    case "routed":
      return "success";
    case "failed":
      return "error";
    case "queued":
    case "draft":
      return "secondary";
    default:
      return "outline";
  }
};

export const factoryStatusLabel = (status: string): string => status.replaceAll("_", " ");
