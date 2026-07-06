'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { parseManual, validateModel } = require('../lib/parser');
const { layoutModel } = require('../lib/layout');
const { toBpmnXml } = require('../lib/bpmn-xml');
const { Store } = require('../lib/store');
const engine = require('../lib/engine');

const MANUAL = `프로세스명: 구매 요청 프로세스

1. 구매 요청서 작성 (담당: 구매요청자)
2. 팀장 승인 (담당: 팀장)
   - 승인 시: 다음 단계
   - 반려 시: 1단계로 이동
3. 금액 검토 (담당: 구매팀)
4. 대표 결재 (담당: 대표)
   - 승인 시: 다음 단계
   - 반려 시: 종료
5. 동시에 진행
   - 발주 처리 (담당: 구매팀)
   - 예산 반영 (담당: 구매팀)
6. 완료 보고 (담당: 구매요청자)`;

function tmpStore() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bpmn-test-')), 'db.json');
  return new Store(file);
}

test('파서: 매뉴얼에서 프로세스 모델 도출', () => {
  const model = validateModel(parseManual(MANUAL));
  assert.strictEqual(model.name, '구매 요청 프로세스');

  const types = {};
  for (const n of model.nodes) types[n.type] = (types[n.type] || 0) + 1;
  assert.strictEqual(types.startEvent, 1);
  assert.strictEqual(types.endEvent, 1);
  assert.strictEqual(types.approvalTask, 2);       // 팀장 승인, 대표 결재
  assert.strictEqual(types.parallelGateway, 1);    // 동시 진행 fork
  assert.strictEqual(types.parallelJoin, 1);
  assert.ok(types.userTask >= 5);                  // 작성, 검토, 발주, 예산, 보고

  // 승인/반려 분기 흐름 검증
  const teamApproval = model.nodes.find(n => n.name.includes('팀장 승인'));
  const outs = model.flows.filter(f => f.source === teamApproval.id);
  assert.ok(outs.some(f => f.condition === 'approve'));
  const rejectFlow = outs.find(f => f.condition === 'reject');
  assert.strictEqual(rejectFlow.target, 's1'); // 1단계로 되돌아감

  // 대표 결재 반려 시 종료
  const ceoApproval = model.nodes.find(n => n.name.includes('대표 결재'));
  const ceoReject = model.flows.find(f => f.source === ceoApproval.id && f.condition === 'reject');
  assert.strictEqual(ceoReject.target, 'end');
});

test('레이아웃: 모든 노드/간선에 좌표 부여', () => {
  const model = validateModel(parseManual(MANUAL));
  const layout = layoutModel(model);
  for (const n of model.nodes) assert.ok(layout.nodes[n.id], `노드 ${n.id} 좌표 없음`);
  for (const f of model.flows) assert.ok(layout.edges[f.id], `간선 ${f.id} 좌표 없음`);
  assert.ok(layout.width > 0 && layout.height > 0);
});

test('BPMN XML: 표준 요소 포함 및 approvalTask 전개', () => {
  const model = validateModel(parseManual(MANUAL));
  const xml = toBpmnXml(model, 'p1');
  assert.ok(xml.includes('<bpmn:definitions'));
  assert.ok(xml.includes('<bpmn:startEvent'));
  assert.ok(xml.includes('<bpmn:endEvent'));
  assert.ok(xml.includes('<bpmn:userTask'));
  assert.ok(xml.includes('<bpmn:exclusiveGateway')); // approvalTask → gateway 전개
  assert.ok(xml.includes('<bpmn:parallelGateway'));
  assert.ok(xml.includes('<bpmndi:BPMNShape'));
  assert.ok(xml.includes('<di:waypoint'));
  assert.ok(xml.includes('name="승인"'));
});

test('엔진: 승인 경로로 프로세스 완주', () => {
  const store = tmpStore();
  const model = validateModel(parseManual(MANUAL));
  const tpl = store.addTemplate(model, MANUAL, 'rule');
  const inst = engine.createInstance(store, tpl, { name: '테스트 구매', initiator: '김요청' });

  const pending = () => inst.tasks.filter(t => t.status === 'pending');

  // 1단계: 요청서 작성
  assert.strictEqual(pending().length, 1);
  assert.strictEqual(pending()[0].kind, 'task');
  engine.completeTask(store, inst, model, pending()[0].id, { user: '김요청' });

  // 2단계: 팀장 승인 → 반려하면 1단계로 되돌아감
  assert.strictEqual(pending()[0].kind, 'approval');
  engine.completeTask(store, inst, model, pending()[0].id, { user: '박팀장', decision: 'reject' });
  assert.strictEqual(pending()[0].nodeId, 's1'); // 다시 1단계

  // 다시 진행: 작성 → 승인 → 검토 → 결재 승인
  engine.completeTask(store, inst, model, pending()[0].id, { user: '김요청' });
  engine.completeTask(store, inst, model, pending()[0].id, { user: '박팀장', decision: 'approve' });
  assert.strictEqual(pending()[0].nodeId, 's3');
  engine.completeTask(store, inst, model, pending()[0].id, { user: '이구매' });
  engine.completeTask(store, inst, model, pending()[0].id, { user: '최대표', decision: 'approve' });

  // 병렬 단계: 2개 태스크 동시 생성
  assert.strictEqual(pending().length, 2);
  engine.completeTask(store, inst, model, pending()[0].id, { user: '이구매' });
  assert.strictEqual(pending().length, 1); // join 대기
  engine.completeTask(store, inst, model, pending()[0].id, { user: '이구매' });

  // 완료 보고 → 종료
  assert.strictEqual(pending().length, 1);
  engine.completeTask(store, inst, model, pending()[0].id, { user: '김요청' });
  assert.strictEqual(inst.status, 'completed');
});

test('엔진: 대표 결재 반려 시 즉시 종료', () => {
  const store = tmpStore();
  const model = validateModel(parseManual(MANUAL));
  const tpl = store.addTemplate(model, MANUAL, 'rule');
  const inst = engine.createInstance(store, tpl, {});
  const pending = () => inst.tasks.filter(t => t.status === 'pending');

  engine.completeTask(store, inst, model, pending()[0].id, {});                        // 작성
  engine.completeTask(store, inst, model, pending()[0].id, { decision: 'approve' });   // 팀장 승인
  engine.completeTask(store, inst, model, pending()[0].id, {});                        // 검토
  engine.completeTask(store, inst, model, pending()[0].id, { decision: 'reject' });    // 대표 반려 → 종료
  assert.strictEqual(inst.status, 'completed');
});

test('파서: 단계가 없으면 오류', () => {
  assert.throws(() => parseManual('그냥 아무 설명 문장'), /업무 단계/);
});
