'use strict';

/**
 * 워크플로 실행 엔진.
 * 템플릿(프로세스 모델)으로부터 인스턴스를 생성하고 토큰을 진행시킨다.
 *  - userTask / approvalTask 에 도달하면 해당 역할의 할 일(task)을 생성하고 대기
 *  - approvalTask 완료 시 decision(approve/reject)에 맞는 condition 흐름으로 분기
 *  - exclusiveGateway 는 판단 태스크(decision task)를 생성 — 담당자가 나갈 흐름을 직접 선택
 *  - parallelGateway 는 모든 나가는 흐름으로 분기, parallelJoin 은 들어오는 흐름 수만큼 도착하면 진행
 */

const MAX_STEPS = 1000;

function indexModel(model) {
  const nodes = new Map(model.nodes.map(n => [n.id, n]));
  const out = new Map();
  const inCount = new Map();
  for (const f of model.flows) {
    if (!out.has(f.source)) out.set(f.source, []);
    out.get(f.source).push(f);
    inCount.set(f.target, (inCount.get(f.target) || 0) + 1);
  }
  return { nodes, out, inCount };
}

function createInstance(store, template, { name, initiator } = {}) {
  const id = `inst${store.nextId()}`;
  const instance = {
    id,
    templateId: template.id,
    templateName: template.model.name,
    name: name || `${template.model.name} #${id.replace('inst', '')}`,
    initiator: initiator || null,
    status: 'running', // running | completed
    createdAt: new Date().toISOString(),
    completedAt: null,
    tasks: [],        // 생성된 할 일/결재 목록
    joinArrivals: {}, // parallelJoin 도착 횟수
    history: [],      // { at, event, nodeId, detail }
  };
  advance(store, instance, template.model, [findStart(template.model)]);
  return instance;
}

function findStart(model) {
  const s = model.nodes.find(n => n.type === 'startEvent');
  if (!s) throw new Error('startEvent가 없습니다.');
  return s.id;
}

function log(instance, event, nodeId, detail) {
  instance.history.push({ at: new Date().toISOString(), event, nodeId: nodeId || null, detail: detail || null });
}

/** 주어진 노드들에서 토큰을 전진시킨다. 대기 노드(태스크)에 도달하면 멈춘다. */
function advance(store, instance, model, nodeIds) {
  const { nodes, out, inCount } = indexModel(model);
  const queue = [...nodeIds];
  let steps = 0;

  while (queue.length > 0) {
    if (++steps > MAX_STEPS) throw new Error('프로세스 진행 한도를 초과했습니다(무한 루프 의심).');
    const nodeId = queue.shift();
    const node = nodes.get(nodeId);
    if (!node) throw new Error(`노드 ${nodeId}를 찾을 수 없습니다.`);
    const outgoing = out.get(nodeId) || [];

    switch (node.type) {
      case 'startEvent':
        log(instance, 'started', nodeId);
        for (const f of outgoing) queue.push(f.target);
        break;

      case 'endEvent': {
        log(instance, 'reached-end', nodeId);
        break;
      }

      case 'userTask':
      case 'approvalTask':
      case 'exclusiveGateway': {
        // exclusiveGateway 도 사람의 판단이 필요한 분기 → 판단 태스크 생성
        const kind = node.type === 'userTask' ? 'task'
          : node.type === 'approvalTask' ? 'approval' : 'decision';
        const options = kind === 'approval'
          ? [{ value: 'approve', label: '승인' }, { value: 'reject', label: '반려' }]
          : kind === 'decision'
            ? outgoing.map(f => ({ value: f.id, label: f.label || f.condition || f.target }))
            : null;
        const task = {
          id: `task${store.nextId()}`,
          instanceId: instance.id,
          nodeId,
          name: node.name,
          kind,                       // task | approval | decision
          assigneeRole: node.role || '담당자',
          status: 'pending',          // pending | done
          options,
          decision: null,
          comment: null,
          completedBy: null,
          createdAt: new Date().toISOString(),
          completedAt: null,
        };
        instance.tasks.push(task);
        log(instance, 'task-created', nodeId, `${task.name} → ${task.assigneeRole}`);
        break;
      }

      case 'parallelGateway':
        log(instance, 'parallel-fork', nodeId);
        for (const f of outgoing) queue.push(f.target);
        break;

      case 'parallelJoin': {
        const arrived = (instance.joinArrivals[nodeId] || 0) + 1;
        instance.joinArrivals[nodeId] = arrived;
        const needed = inCount.get(nodeId) || 1;
        if (arrived >= needed) {
          instance.joinArrivals[nodeId] = 0;
          log(instance, 'parallel-join', nodeId);
          for (const f of outgoing) queue.push(f.target);
        }
        break;
      }

      default:
        throw new Error(`지원하지 않는 노드 유형: ${node.type}`);
    }
  }

  // 대기 중인 태스크가 없고 종료 이벤트에 도달했으면 완료 처리
  const hasPending = instance.tasks.some(t => t.status === 'pending');
  const reachedEnd = instance.history.some(h => h.event === 'reached-end');
  if (!hasPending && reachedEnd && instance.status === 'running') {
    instance.status = 'completed';
    instance.completedAt = new Date().toISOString();
    log(instance, 'completed', null);
  }
}

/**
 * 태스크 완료 처리.
 * @param {object} payload { user, decision, comment }
 *   - approval: decision = 'approve' | 'reject'
 *   - decision: decision = 선택한 flow id
 */
function completeTask(store, instance, model, taskId, payload = {}) {
  if (instance.status !== 'running') throw new Error('이미 종료된 프로세스입니다.');
  const task = instance.tasks.find(t => t.id === taskId);
  if (!task) throw new Error('태스크를 찾을 수 없습니다.');
  if (task.status !== 'pending') throw new Error('이미 처리된 태스크입니다.');

  const { out } = indexModel(model);
  const outgoing = out.get(task.nodeId) || [];
  let nextTargets = [];

  if (task.kind === 'approval') {
    const decision = payload.decision;
    if (decision !== 'approve' && decision !== 'reject') {
      throw new Error('결재는 decision(approve/reject)이 필요합니다.');
    }
    const flow = outgoing.find(f => f.condition === decision)
      || outgoing.find(f => f.label === (decision === 'approve' ? '승인' : '반려'));
    if (!flow) throw new Error(`'${decision}'에 해당하는 분기 흐름이 없습니다.`);
    task.decision = decision;
    nextTargets = [flow.target];
    log(instance, decision === 'approve' ? 'approved' : 'rejected', task.nodeId,
      `${task.name} — ${payload.user || ''} ${payload.comment || ''}`.trim());
  } else if (task.kind === 'decision') {
    const flow = outgoing.find(f => f.id === payload.decision)
      || outgoing.find(f => f.label === payload.decision || f.condition === payload.decision);
    if (!flow) throw new Error('선택한 분기 흐름을 찾을 수 없습니다.');
    task.decision = flow.label || flow.id;
    nextTargets = [flow.target];
    log(instance, 'decided', task.nodeId, `${task.name} → ${flow.label || flow.target}`);
  } else {
    if (outgoing.length === 0) throw new Error('나가는 흐름이 없는 태스크입니다.');
    nextTargets = [outgoing[0].target];
    log(instance, 'task-done', task.nodeId, task.name);
  }

  task.status = 'done';
  task.comment = payload.comment || null;
  task.completedBy = payload.user || null;
  task.completedAt = new Date().toISOString();

  advance(store, instance, model, nextTargets);
  return task;
}

/** 인스턴스의 노드별 상태 요약 (다이어그램 색칠용) */
function nodeStates(instance) {
  const states = {}; // nodeId → 'active' | 'done'
  for (const t of instance.tasks) {
    if (t.status === 'pending') states[t.nodeId] = 'active';
    else if (!states[t.nodeId]) states[t.nodeId] = 'done';
  }
  for (const h of instance.history) {
    if ((h.event === 'started' || h.event === 'parallel-fork' || h.event === 'parallel-join') && h.nodeId && !states[h.nodeId]) {
      states[h.nodeId] = 'done';
    }
    if (h.event === 'reached-end' && h.nodeId) states[h.nodeId] = 'done';
  }
  return states;
}

module.exports = { createInstance, completeTask, nodeStates, findStart, advance };
