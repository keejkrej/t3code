import { createFileRoute } from "@tanstack/react-router";

import FactoryPage from "../components/factory/FactoryPage";

export interface FactorySearch {
  readonly run?: string;
  readonly template?: string;
}

const textParam = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;

export const Route = createFileRoute("/_chat/factory")({
  component: FactoryPage,
  validateSearch: (raw: Record<string, unknown>): FactorySearch => {
    const run = textParam(Array.isArray(raw.run) ? raw.run[0] : raw.run);
    const template = textParam(Array.isArray(raw.template) ? raw.template[0] : raw.template);
    return {
      ...(run ? { run } : {}),
      ...(template ? { template } : {}),
    };
  },
});
