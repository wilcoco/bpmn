'use strict';

/**
 * 프로세스 모델 자동 레이아웃 (좌→우 계층 배치).
 * 반환: { nodes: {id → {x,y,w,h}}, edges: {flowId → [ {x,y}... ]}, width, height }
 * 역방향(뒤로 가는) 흐름은 노드 아래쪽으로 우회시킨다.
 */

const SIZES = {
  startEvent: { w: 40, h: 40 },
  endEvent: { w: 40, h: 40 },
  userTask: { w: 150, h: 66 },
  approvalTask: { w: 150, h: 66 },
  exclusiveGateway: { w: 54, h: 54 },
  parallelGateway: { w: 54, h: 54 },
  parallelJoin: { w: 54, h: 54 },
};
const COL_GAP = 70;
const ROW_GAP = 46;
const MARGIN = 50;

function layoutModel(model) {
  const nodeById = new Map(model.nodes.map(n => [n.id, n]));
  const out = new Map();
  for (const f of model.flows) {
    if (!out.has(f.source)) out.set(f.source, []);
    out.get(f.source).push(f);
  }

  const start = model.nodes.find(n => n.type === 'startEvent');
  // BFS로 전방 간선만 사용해 레이어 결정 (최장 경로)
  const layer = new Map();
  const visiting = new Set();
  const visited = new Set();
  const backEdges = new Set();

  function dfs(id, depth) {
    if (visiting.has(id)) return; // 사이클
    const cur = layer.get(id);
    if (cur !== undefined && cur >= depth && visited.has(id)) return;
    layer.set(id, Math.max(cur === undefined ? -1 : cur, depth));
    visiting.add(id);
    for (const f of out.get(id) || []) {
      if (visiting.has(f.target)) { backEdges.add(f.id); continue; }
      dfs(f.target, (layer.get(id) || 0) + 1);
    }
    visiting.delete(id);
    visited.add(id);
  }
  dfs(start ? start.id : model.nodes[0].id, 0);
  // 도달 못한 노드 처리
  for (const n of model.nodes) if (!layer.has(n.id)) layer.set(n.id, 0);

  // endEvent 를 마지막 레이어로 밀기
  const maxLayer = Math.max(...layer.values());
  for (const n of model.nodes) {
    if (n.type === 'endEvent') layer.set(n.id, Math.max(layer.get(n.id), maxLayer));
  }

  // 레이어별 정렬
  const byLayer = new Map();
  for (const n of model.nodes) {
    const l = layer.get(n.id);
    if (!byLayer.has(l)) byLayer.set(l, []);
    byLayer.get(l).push(n);
  }

  // 각 레이어의 x 오프셋 (레이어 내 최대 폭 기준)
  const layerKeys = [...byLayer.keys()].sort((a, b) => a - b);
  const layerX = new Map();
  let x = MARGIN;
  for (const l of layerKeys) {
    const w = Math.max(...byLayer.get(l).map(n => SIZES[n.type].w));
    layerX.set(l, { x, w });
    x += w + COL_GAP;
  }
  const totalWidth = x - COL_GAP + MARGIN;

  // 세로 배치
  const positions = {};
  let maxBottom = 0;
  for (const l of layerKeys) {
    const nodesInLayer = byLayer.get(l);
    const totalH = nodesInLayer.reduce((s, n) => s + SIZES[n.type].h, 0) + ROW_GAP * (nodesInLayer.length - 1);
    let y = Math.max(MARGIN, MARGIN + (140 - totalH / nodesInLayer.length) / 2);
    for (const n of nodesInLayer) {
      const size = SIZES[n.type];
      const cx = layerX.get(l).x + (layerX.get(l).w - size.w) / 2;
      positions[n.id] = { x: Math.round(cx), y: Math.round(y), w: size.w, h: size.h };
      y += size.h + ROW_GAP;
      maxBottom = Math.max(maxBottom, y);
    }
  }

  // 세로 중앙 정렬: 단일 노드 레이어를 전체 중앙 라인에 맞춤
  const centerY = MARGIN + 33;
  for (const l of layerKeys) {
    const nodesInLayer = byLayer.get(l);
    if (nodesInLayer.length === 1) {
      const p = positions[nodesInLayer[0].id];
      p.y = Math.round(centerY - p.h / 2 + 33);
    }
  }
  maxBottom = Math.max(...Object.values(positions).map(p => p.y + p.h));

  // 간선 웨이포인트
  const edges = {};
  const bottomLane = maxBottom + 50;
  let laneOffset = 0;
  for (const f of model.flows) {
    const s = positions[f.source];
    const t = positions[f.target];
    const sl = layer.get(f.source);
    const tl = layer.get(f.target);
    if (backEdges.has(f.id) || tl <= sl) {
      // 뒤로 가는 흐름: 아래로 우회
      const lane = bottomLane + laneOffset;
      laneOffset += 26;
      edges[f.id] = [
        { x: s.x + s.w / 2, y: s.y + s.h },
        { x: s.x + s.w / 2, y: lane },
        { x: t.x + t.w / 2, y: lane },
        { x: t.x + t.w / 2, y: t.y + t.h },
      ];
    } else {
      const p1 = { x: s.x + s.w, y: s.y + s.h / 2 };
      const p2 = { x: t.x, y: t.y + t.h / 2 };
      if (Math.abs(p1.y - p2.y) < 4) {
        edges[f.id] = [p1, p2];
      } else {
        const midX = (p1.x + p2.x) / 2;
        edges[f.id] = [p1, { x: midX, y: p1.y }, { x: midX, y: p2.y }, p2];
      }
    }
  }

  const height = bottomLane + laneOffset + MARGIN;
  return { nodes: positions, edges, width: totalWidth, height };
}

module.exports = { layoutModel, SIZES };
