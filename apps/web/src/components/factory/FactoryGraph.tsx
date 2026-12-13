import type {
  FactoryRunStatus,
  FactoryStage,
  FactoryStageRun,
  FactoryStageRunStatus,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ArrowRightIcon, MaximizeIcon, MinusIcon, PlusIcon, RotateCcwIcon } from "lucide-react";
import { memo, useEffect, useRef, useState } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { factoryStatusLabel, factoryStatusVariant } from "./factoryStatus";

/**
 * The blueprint drawn as a diagram the supervisor can move around: stations as
 * cards, blueprint edges as arrows carrying their `when` condition, and the
 * route a run actually took lit up. The spec defines the factory as data;
 * this canvas is only how this runtime chooses to show it.
 */

const NODE_W = 176;
const NODE_H = 96;
const GAP_X = 84;
const GAP_Y = 30;
const PAD = 28;
const END_ID = "__end";
const MIN_ZOOM = 0.2;
const MAX_ZOOM = 2.5;

interface GraphEdge {
  readonly key: string;
  readonly from: string;
  readonly to: string;
  readonly toRaw: string;
  readonly when: string | null;
}

interface GraphLayout {
  readonly positions: ReadonlyMap<string, { readonly x: number; readonly y: number }>;
  readonly edges: ReadonlyArray<GraphEdge>;
  readonly width: number;
  readonly height: number;
  readonly hasEnd: boolean;
}

const layoutStages = (stages: ReadonlyArray<FactoryStage>): GraphLayout => {
  const stageNames = stages.map((stage) => stage.name);
  const known = new Set(stageNames);
  const edges: Array<GraphEdge> = [];
  let hasEnd = false;
  for (const stage of stages) {
    for (const edge of stage.edges) {
      if (edge.to === "end") hasEnd = true;
      const to = edge.to === "end" ? END_ID : edge.to;
      if (to !== END_ID && !known.has(to)) continue;
      edges.push({
        key: `${stage.name}->${to}:${edge.when ?? ""}`,
        from: stage.name,
        to,
        toRaw: edge.to,
        when: edge.when,
      });
    }
  }
  const ids = hasEnd ? [...stageNames, END_ID] : stageNames;
  const incoming = new Map<string, number>(ids.map((id) => [id, 0]));
  for (const edge of edges) {
    if (edge.from !== edge.to) incoming.set(edge.to, (incoming.get(edge.to) ?? 0) + 1);
  }
  // Layer by longest forward path, so a shortcut edge (triage straight to
  // handoff) never pulls a late station to the front. A DFS from the roots
  // marks loop-back edges first; those draw backwards but do not layer.
  const backEdges = new Set<string>();
  const state = new Map<string, "stack" | "done">();
  const visit = (id: string) => {
    state.set(id, "stack");
    for (const edge of edges) {
      if (edge.from !== id) continue;
      if (edge.to === id || state.get(edge.to) === "stack") backEdges.add(edge.key);
      else if (!state.has(edge.to)) visit(edge.to);
    }
    state.set(id, "done");
  };
  for (const id of ids) {
    if ((incoming.get(id) ?? 0) === 0 && !state.has(id)) visit(id);
  }
  for (const id of ids) {
    if (!state.has(id)) visit(id);
  }
  const layerOf = new Map<string, number>(ids.map((id) => [id, 0]));
  for (let pass = 0; pass < ids.length; pass++) {
    let changed = false;
    for (const edge of edges) {
      if (backEdges.has(edge.key)) continue;
      const next = (layerOf.get(edge.from) ?? 0) + 1;
      if (next > (layerOf.get(edge.to) ?? 0)) {
        layerOf.set(edge.to, next);
        changed = true;
      }
    }
    if (!changed) break;
  }
  const maxLayer = Math.max(0, ...layerOf.values());
  const byLayer = new Map<number, Array<string>>();
  for (const id of ids) {
    const layer = layerOf.get(id) ?? 0;
    byLayer.set(layer, [...(byLayer.get(layer) ?? []), id]);
  }
  const tallest = Math.max(1, ...[...byLayer.values()].map((row) => row.length));
  const contentH = tallest * NODE_H + (tallest - 1) * GAP_Y;
  const positions = new Map<string, { x: number; y: number }>();
  for (const [layer, row] of byLayer) {
    const rowH = row.length * NODE_H + (row.length - 1) * GAP_Y;
    row.forEach((id, index) => {
      positions.set(id, {
        x: PAD + layer * (NODE_W + GAP_X),
        y: PAD + (contentH - rowH) / 2 + index * (NODE_H + GAP_Y),
      });
    });
  }
  const hasBackEdge = edges.some((edge) => {
    const from = positions.get(edge.from);
    const to = positions.get(edge.to);
    return from && to && to.x <= from.x;
  });
  return {
    positions,
    edges,
    width: PAD * 2 + (maxLayer + 1) * NODE_W + maxLayer * GAP_X,
    height: PAD * 2 + contentH + (hasBackEdge ? 64 : 0),
    hasEnd,
  };
};

const cubicPoint = (p0: number, p1: number, p2: number, p3: number, t: number): number =>
  (1 - t) ** 3 * p0 + 3 * (1 - t) ** 2 * t * p1 + 3 * (1 - t) * t ** 2 * p2 + t ** 3 * p3;

const edgeGeometry = (
  from: { x: number; y: number },
  to: { x: number; y: number },
  self: boolean,
  labelT: number,
): { path: string; labelX: number; labelY: number } => {
  if (self) {
    const x1 = from.x + NODE_W * 0.72;
    const x2 = from.x + NODE_W * 0.28;
    const top = from.y;
    return {
      path: `M ${x1} ${top} C ${x1} ${top - 46}, ${x2} ${top - 46}, ${x2} ${top}`,
      labelX: (x1 + x2) / 2,
      labelY: top - 40,
    };
  }
  const sx = from.x + NODE_W;
  const sy = from.y + NODE_H / 2;
  const tx = to.x;
  const ty = to.y + NODE_H / 2;
  const sag = tx <= from.x ? 76 : 0;
  const c1x = sx + 42;
  const c2x = tx - 42;
  return {
    path: `M ${sx} ${sy} C ${c1x} ${sy + sag}, ${c2x} ${ty + sag}, ${tx} ${ty}`,
    labelX: cubicPoint(sx, c1x, c2x, tx, labelT),
    labelY: cubicPoint(sy, sy + sag, ty + sag, ty, labelT) - 6,
  };
};

const truncateLabel = (text: string): string =>
  text.length <= 30 ? text : `${text.slice(0, 29).trimEnd()}…`;

interface ViewState {
  readonly x: number;
  readonly y: number;
  readonly k: number;
}

interface FactoryGraphProps {
  readonly stages: ReadonlyArray<FactoryStage>;
  /** Latest visit per stage, when showing a run; omit for a template preview. */
  readonly stageRuns?: ReadonlyMap<string, FactoryStageRun>;
  readonly runStatus?: FactoryRunStatus | null;
  readonly selectedStage: string | null;
  readonly onSelectStage?: (stage: string) => void;
}

export const FactoryGraph = memo(function FactoryGraph(props: FactoryGraphProps) {
  // A different blueprint gets a fresh canvas: dragged stations and the camera
  // belong to one diagram, not to whichever template loads next.
  const layoutKey = props.stages.map((stage) => stage.name).join("\n");
  return <FactoryGraphCanvas key={layoutKey} {...props} />;
});

function FactoryGraphCanvas(props: FactoryGraphProps) {
  const gt = useGT();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [view, setView] = useState<ViewState>({ x: 0, y: 0, k: 1 });
  const [offsets, setOffsets] = useState<ReadonlyMap<string, { x: number; y: number }>>(new Map());
  const dragRef = useRef<{
    mode: "pan" | "node";
    id?: string;
    startX: number;
    startY: number;
    baseX: number;
    baseY: number;
    moved: boolean;
  } | null>(null);

  const layout = layoutStages(props.stages);

  const fitAll = useStableCallback(() => {
    const container = containerRef.current;
    if (!container) return;
    const k = Math.max(
      MIN_ZOOM,
      Math.min(container.clientWidth / layout.width, container.clientHeight / layout.height, 1.2),
    );
    setView({
      k,
      x: (container.clientWidth - layout.width * k) / 2,
      y: (container.clientHeight - layout.height * k) / 2,
    });
  });

  // First paint favors legibility over completeness: a wide line fitted whole
  // is unreadable, so start at a readable zoom anchored to the line's start.
  const fitReadable = useStableCallback(() => {
    const container = containerRef.current;
    if (!container) return;
    const fitK = Math.min(
      container.clientWidth / layout.width,
      container.clientHeight / layout.height,
      1.2,
    );
    const k = Math.max(MIN_ZOOM, Math.min(1.2, Math.max(fitK, 0.55)));
    setView({
      k,
      x: k === fitK ? (container.clientWidth - layout.width * k) / 2 : 8,
      y: (container.clientHeight - layout.height * k) / 2,
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fits the camera to the mounted DOM node's size once; nothing in React knows it earlier.
  useEffect(() => {
    fitReadable();
  }, [fitReadable]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a non-passive wheel listener on the canvas DOM node while mounted, so zooming never scrolls the page.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = container.getBoundingClientRect();
      const px = event.clientX - rect.left;
      const py = event.clientY - rect.top;
      setView((current) => {
        const k = Math.max(
          MIN_ZOOM,
          Math.min(MAX_ZOOM, current.k * (event.deltaY < 0 ? 1.12 : 0.89)),
        );
        const worldX = (px - current.x) / current.k;
        const worldY = (py - current.y) / current.k;
        return { k, x: px - worldX * k, y: py - worldY * k };
      });
    };
    container.addEventListener("wheel", onWheel, { passive: false });
    return () => container.removeEventListener("wheel", onWheel);
  }, []);

  const zoomBy = (factor: number) => {
    const container = containerRef.current;
    if (!container) return;
    const px = container.clientWidth / 2;
    const py = container.clientHeight / 2;
    setView((current) => {
      const k = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, current.k * factor));
      const worldX = (px - current.x) / current.k;
      const worldY = (py - current.y) / current.k;
      return { k, x: px - worldX * k, y: py - worldY * k };
    });
  };

  const positionOf = (id: string): { x: number; y: number } | null => {
    const base = layout.positions.get(id);
    if (!base) return null;
    const offset = offsets.get(id);
    return offset ? { x: base.x + offset.x, y: base.y + offset.y } : base;
  };

  const onPointerDown = (event: React.PointerEvent, nodeId?: string) => {
    if (event.button !== 0) return;
    const base = nodeId ? (offsets.get(nodeId) ?? { x: 0, y: 0 }) : { x: view.x, y: view.y };
    dragRef.current = {
      mode: nodeId ? "node" : "pan",
      ...(nodeId ? { id: nodeId } : {}),
      startX: event.clientX,
      startY: event.clientY,
      baseX: base.x,
      baseY: base.y,
      moved: false,
    };
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
    if (drag.mode === "pan") {
      setView((current) => ({ ...current, x: drag.baseX + dx, y: drag.baseY + dy }));
    } else if (drag.id) {
      const id = drag.id;
      setOffsets((current) =>
        new Map(current).set(id, { x: drag.baseX + dx / view.k, y: drag.baseY + dy / view.k }),
      );
    }
  };

  const onPointerUp = (nodeId?: string) => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (drag?.mode === "node" && !drag.moved && nodeId && nodeId !== END_ID) {
      props.onSelectStage?.(nodeId);
    }
  };

  const stageStatus = (stage: FactoryStage): FactoryStageRunStatus =>
    props.stageRuns?.get(stage.name)?.status ?? "pending";
  const edgeTaken = (edge: GraphEdge): boolean =>
    props.stageRuns?.get(edge.from)?.routeTo === edge.toRaw;
  const edgeNearSelection = (edge: GraphEdge): boolean =>
    props.selectedStage !== null &&
    (edge.from === props.selectedStage || edge.to === props.selectedStage);

  return (
    <div
      ref={containerRef}
      className="relative h-[430px] touch-none overflow-hidden rounded-md border border-border bg-background select-none"
      onPointerDown={(event) => onPointerDown(event)}
      onPointerMove={onPointerMove}
      onPointerUp={() => onPointerUp()}
    >
      <div
        className="absolute top-0 left-0"
        style={{
          width: layout.width,
          height: layout.height,
          transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})`,
          transformOrigin: "0 0",
        }}
      >
        <svg
          width={layout.width}
          height={layout.height}
          className="absolute top-0 left-0 overflow-visible"
          aria-hidden
        >
          <defs>
            <marker
              id="factory-arrow"
              viewBox="0 0 10 10"
              refX={9}
              refY={5}
              markerWidth={7}
              markerHeight={7}
              orient="auto-start-reverse"
            >
              <path d="M 0 0 L 10 5 L 0 10 z" style={{ fill: "var(--muted-foreground)" }} />
            </marker>
            <marker
              id="factory-arrow-taken"
              viewBox="0 0 10 10"
              refX={9}
              refY={5}
              markerWidth={7}
              markerHeight={7}
              orient="auto-start-reverse"
            >
              <path d="M 0 0 L 10 5 L 0 10 z" style={{ fill: "var(--success)" }} />
            </marker>
            <marker
              id="factory-arrow-failed"
              viewBox="0 0 10 10"
              refX={9}
              refY={5}
              markerWidth={7}
              markerHeight={7}
              orient="auto-start-reverse"
            >
              <path d="M 0 0 L 10 5 L 0 10 z" style={{ fill: "var(--destructive)" }} />
            </marker>
          </defs>
          {layout.edges.map((edge) => {
            const from = positionOf(edge.from);
            const to = positionOf(edge.to);
            if (!from || !to) return null;
            const taken = edgeTaken(edge);
            const fromStatus = props.stageRuns?.get(edge.from)?.status;
            const failedStart = taken && fromStatus === "failed";
            const near = edgeNearSelection(edge);
            // Stagger sibling labels along their curves so conditions from one
            // station do not pile onto the same spot.
            const siblings = layout.edges.filter(
              (sibling) => sibling.from === edge.from && sibling.when,
            );
            const siblingIndex = Math.max(
              0,
              siblings.findIndex((sibling) => sibling.key === edge.key),
            );
            const labelT = siblings.length > 1 ? 0.3 + 0.2 * (siblingIndex % 3) : 0.5;
            const { path, labelX, labelY } = edgeGeometry(from, to, edge.from === edge.to, labelT);
            const stroke = failedStart
              ? "var(--destructive)"
              : taken
                ? "var(--success)"
                : near
                  ? "var(--ring)"
                  : "var(--muted-foreground)";
            return (
              <g key={edge.key} opacity={taken || near || !props.stageRuns ? 1 : 0.55}>
                <path
                  d={path}
                  fill="none"
                  strokeWidth={taken ? 2 : 1.25}
                  strokeDasharray={!taken && edge.when ? "5 4" : undefined}
                  markerEnd={`url(#${failedStart ? "factory-arrow-failed" : taken ? "factory-arrow-taken" : "factory-arrow"})`}
                  style={{ stroke }}
                />
                {edge.when ? (
                  <text
                    x={labelX}
                    y={labelY}
                    textAnchor="middle"
                    fontSize={10}
                    paintOrder="stroke"
                    strokeWidth={3}
                    style={{ fill: "var(--muted-foreground)", stroke: "var(--background)" }}
                  >
                    <title>{edge.when}</title>
                    {truncateLabel(edge.when)}
                  </text>
                ) : null}
              </g>
            );
          })}
        </svg>

        {props.stages.map((stage) => {
          const position = positionOf(stage.name);
          if (!position) return null;
          const stageRun = props.stageRuns?.get(stage.name);
          const status = stageStatus(stage);
          const selected = props.selectedStage === stage.name;
          const binding = stageRun?.binding ?? stage.binding;
          return (
            <div
              key={stage.name}
              role="button"
              tabIndex={0}
              aria-label={stage.name}
              onPointerDown={(event) => {
                event.stopPropagation();
                onPointerDown(event, stage.name);
              }}
              onPointerUp={(event) => {
                event.stopPropagation();
                onPointerUp(stage.name);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") props.onSelectStage?.(stage.name);
              }}
              className={cn(
                "absolute flex cursor-grab flex-col gap-1 overflow-hidden rounded-md border px-3 py-2.5 active:cursor-grabbing",
                selected
                  ? "border-ring bg-accent/40"
                  : "border-border bg-background hover:bg-accent/25",
                (status === "running" || status === "dispatching") && "border-info/50",
                status === "waiting_gate" && "border-warning/60",
                status === "failed" && "border-destructive/60",
              )}
              style={{ left: position.x, top: position.y, width: NODE_W, height: NODE_H }}
            >
              <span className="flex items-center gap-1.5 text-xs font-medium">
                {(status === "running" || status === "dispatching") && (
                  <Spinner className="size-3 shrink-0" />
                )}
                <span className="truncate">{stage.name}</span>
                {stage.gates.length > 0 ? (
                  <Badge variant="warning" size="sm" className="ml-auto shrink-0">
                    <T>gate</T>
                  </Badge>
                ) : null}
              </span>
              <span className="truncate text-2xs text-muted-foreground">
                {binding ? `${binding.instanceId} · ${binding.model ?? ""}` : stage.worker}
              </span>
              <span className="flex items-center gap-1">
                {props.stageRuns ? (
                  <Badge variant={factoryStatusVariant(status)} size="sm">
                    {factoryStatusLabel(status)}
                  </Badge>
                ) : (
                  <span className="text-2xs text-muted-foreground">{stage.worker}</span>
                )}
                {stageRun && stageRun.attempt > 1 ? (
                  <span className="text-2xs text-muted-foreground">×{stageRun.attempt}</span>
                ) : null}
              </span>
              {stageRun?.routeTo ? (
                <span className="flex items-center gap-0.5 truncate text-2xs text-muted-foreground">
                  <ArrowRightIcon aria-hidden className="size-3 shrink-0" />
                  {stageRun.routeTo}
                  {stageRun.routeDecidedBy ? ` · ${stageRun.routeDecidedBy}` : ""}
                </span>
              ) : null}
            </div>
          );
        })}

        {layout.hasEnd
          ? (() => {
              const position = positionOf(END_ID);
              if (!position) return null;
              return (
                <div
                  className={cn(
                    "absolute flex items-center justify-center rounded-md border px-3 text-xs font-medium",
                    props.runStatus === "succeeded"
                      ? "border-success/50 bg-success/8"
                      : "border-border text-muted-foreground",
                  )}
                  style={{
                    left: position.x,
                    top: position.y + NODE_H / 2 - 17,
                    width: 72,
                    height: 34,
                  }}
                >
                  <T>End</T>
                </div>
              );
            })()
          : null}
      </div>

      <div className="absolute right-2 bottom-2 flex items-center gap-1">
        <Button
          size="icon-sm"
          variant="outline"
          aria-label={gt`Zoom in`}
          onClick={() => zoomBy(1.2)}
        >
          <PlusIcon aria-hidden />
        </Button>
        <Button
          size="icon-sm"
          variant="outline"
          aria-label={gt`Zoom out`}
          onClick={() => zoomBy(0.83)}
        >
          <MinusIcon aria-hidden />
        </Button>
        <Button size="icon-sm" variant="outline" aria-label={gt`Fit diagram`} onClick={fitAll}>
          <MaximizeIcon aria-hidden />
        </Button>
        <Button
          size="icon-sm"
          variant="outline"
          aria-label={gt`Reset layout`}
          onClick={() => {
            setOffsets(new Map());
            fitReadable();
          }}
        >
          <RotateCcwIcon aria-hidden />
        </Button>
      </div>
      <p className="absolute bottom-2 left-2 text-2xs text-muted-foreground">
        <T>Drag to pan · scroll to zoom · drag a station to rearrange</T>
      </p>
    </div>
  );
}
