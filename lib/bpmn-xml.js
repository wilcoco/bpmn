'use strict';

/**
 * 프로세스 모델 → BPMN 2.0 XML (다이어그램 DI 포함) 내보내기.
 * Camunda Modeler / bpmn.io 등 표준 도구에서 열 수 있다.
 *
 * approvalTask 는 표준 BPMN 으로 표현하기 위해
 * userTask(결재) + exclusiveGateway(승인 여부) 조합으로 전개한다.
 */

const { layoutModel } = require('./layout');

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

/** approvalTask 를 userTask + exclusiveGateway 로 전개한 확장 모델 생성 */
function expandModel(model) {
  const nodes = [];
  const flows = [];
  let fid = 0;
  const nf = (source, target, label, condition) =>
    flows.push({ id: `xf${++fid}`, source, target, label, condition });

  const approvalIds = new Set(model.nodes.filter(n => n.type === 'approvalTask').map(n => n.id));

  for (const n of model.nodes) {
    if (n.type === 'approvalTask') {
      nodes.push({ ...n, type: 'userTask', id: n.id });
      nodes.push({ id: `${n.id}_gw`, type: 'exclusiveGateway', name: '승인 여부', role: n.role, description: null });
      nf(n.id, `${n.id}_gw`, null, null);
    } else {
      nodes.push({ ...n });
    }
  }
  for (const f of model.flows) {
    const source = approvalIds.has(f.source) ? `${f.source}_gw` : f.source;
    flows.push({ ...f, source });
  }
  return { ...model, nodes, flows };
}

const TAGS = {
  startEvent: 'startEvent',
  endEvent: 'endEvent',
  userTask: 'userTask',
  exclusiveGateway: 'exclusiveGateway',
  parallelGateway: 'parallelGateway',
  parallelJoin: 'parallelGateway',
};

function toBpmnXml(model, processId = 'Process_1') {
  const expanded = expandModel(model);
  const layout = layoutModel(expanded);

  const incoming = new Map();
  const outgoing = new Map();
  for (const f of expanded.flows) {
    if (!outgoing.has(f.source)) outgoing.set(f.source, []);
    if (!incoming.has(f.target)) incoming.set(f.target, []);
    outgoing.get(f.source).push(f.id);
    incoming.get(f.target).push(f.id);
  }

  const nodeXml = expanded.nodes.map(n => {
    const tag = TAGS[n.type];
    const inc = (incoming.get(n.id) || []).map(id => `      <bpmn:incoming>${id}</bpmn:incoming>`).join('\n');
    const outg = (outgoing.get(n.id) || []).map(id => `      <bpmn:outgoing>${id}</bpmn:outgoing>`).join('\n');
    const doc = n.role ? `      <bpmn:documentation>담당: ${esc(n.role)}</bpmn:documentation>\n` : '';
    const body = [doc, inc, outg].filter(Boolean).join('\n');
    return `    <bpmn:${tag} id="${esc(n.id)}" name="${esc(n.name)}">\n${body}\n    </bpmn:${tag}>`;
  }).join('\n');

  const flowXml = expanded.flows.map(f => {
    const name = f.label ? ` name="${esc(f.label)}"` : '';
    return `    <bpmn:sequenceFlow id="${esc(f.id)}"${name} sourceRef="${esc(f.source)}" targetRef="${esc(f.target)}" />`;
  }).join('\n');

  const shapesXml = expanded.nodes.map(n => {
    const p = layout.nodes[n.id];
    return `      <bpmndi:BPMNShape id="${esc(n.id)}_di" bpmnElement="${esc(n.id)}">
        <dc:Bounds x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" />
      </bpmndi:BPMNShape>`;
  }).join('\n');

  const edgesXml = expanded.flows.map(f => {
    const pts = layout.edges[f.id] || [];
    const wp = pts.map(pt => `        <di:waypoint x="${Math.round(pt.x)}" y="${Math.round(pt.y)}" />`).join('\n');
    return `      <bpmndi:BPMNEdge id="${esc(f.id)}_di" bpmnElement="${esc(f.id)}">\n${wp}\n      </bpmndi:BPMNEdge>`;
  }).join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"
    xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI"
    xmlns:dc="http://www.omg.org/spec/DD/20100524/DC"
    xmlns:di="http://www.omg.org/spec/DD/20100524/DI"
    id="Definitions_1" targetNamespace="http://bpmn.io/schema/bpmn">
  <bpmn:process id="${esc(processId)}" name="${esc(model.name)}" isExecutable="true">
${nodeXml}
${flowXml}
  </bpmn:process>
  <bpmndi:BPMNDiagram id="BPMNDiagram_1">
    <bpmndi:BPMNPlane id="BPMNPlane_1" bpmnElement="${esc(processId)}">
${shapesXml}
${edgesXml}
    </bpmndi:BPMNPlane>
  </bpmndi:BPMNDiagram>
</bpmn:definitions>
`;
}

module.exports = { toBpmnXml, expandModel };
