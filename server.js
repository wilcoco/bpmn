'use strict';

const path = require('path');
const express = require('express');

const { parseManual, validateModel } = require('./lib/parser');
const { parseManualWithClaude, hasCredentials } = require('./lib/claude-parser');
const { layoutModel } = require('./lib/layout');
const { toBpmnXml } = require('./lib/bpmn-xml');
const { createStore } = require('./lib/store');
const engine = require('./lib/engine');

const app = express();
const store = createStore();
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const wrap = fn => async (req, res) => {
  try {
    await fn(req, res);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

// ---------- 파싱 ----------
app.post('/api/parse', wrap(async (req, res) => {
  const { text, engine: engineChoice } = req.body || {};
  if (!text || !text.trim()) throw new Error('매뉴얼 텍스트가 비어 있습니다.');

  let model, parsedBy;
  const wantClaude = engineChoice === 'claude' || (engineChoice !== 'rule' && hasCredentials());
  if (wantClaude) {
    try {
      model = await parseManualWithClaude(text);
      parsedBy = 'claude';
    } catch (err) {
      if (engineChoice === 'claude') throw new Error(`Claude 파싱 실패: ${err.message}`);
      model = validateModel(parseManual(text));
      parsedBy = 'rule';
    }
  } else {
    model = validateModel(parseManual(text));
    parsedBy = 'rule';
  }
  res.json({ model, parsedBy, layout: layoutModel(model), claudeAvailable: hasCredentials() });
}));

// ---------- 템플릿 ----------
app.get('/api/templates', wrap((req, res) => {
  res.json(store.templates.map(t => ({
    id: t.id, name: t.model.name, description: t.model.description,
    roles: t.model.roles, createdAt: t.createdAt, parsedBy: t.parsedBy,
    steps: t.model.nodes.filter(n => n.type === 'userTask' || n.type === 'approvalTask').length,
  })));
}));

app.post('/api/templates', wrap(async (req, res) => {
  const { model, sourceText, parsedBy } = req.body || {};
  const validated = validateModel(model);
  const t = await store.addTemplate(validated, sourceText, parsedBy);
  res.json(t);
}));

app.get('/api/templates/:id', wrap((req, res) => {
  const t = store.getTemplate(req.params.id);
  if (!t) throw new Error('템플릿을 찾을 수 없습니다.');
  res.json({ ...t, layout: layoutModel(t.model) });
}));

app.delete('/api/templates/:id', wrap(async (req, res) => {
  await store.removeTemplate(req.params.id);
  res.json({ ok: true });
}));

app.get('/api/templates/:id/bpmn', wrap((req, res) => {
  const t = store.getTemplate(req.params.id);
  if (!t) throw new Error('템플릿을 찾을 수 없습니다.');
  const xml = toBpmnXml(t.model, t.id);
  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(t.model.name)}.bpmn"`);
  res.send(xml);
}));

// ---------- 인스턴스 (실제 업무 운영) ----------
app.get('/api/instances', wrap((req, res) => {
  res.json(store.instances.map(i => ({
    id: i.id, name: i.name, templateId: i.templateId, templateName: i.templateName,
    status: i.status, createdAt: i.createdAt, completedAt: i.completedAt,
    pendingTasks: i.tasks.filter(t => t.status === 'pending')
      .map(t => ({ name: t.name, assigneeRole: t.assigneeRole, kind: t.kind })),
  })));
}));

app.post('/api/templates/:id/instances', wrap(async (req, res) => {
  const t = store.getTemplate(req.params.id);
  if (!t) throw new Error('템플릿을 찾을 수 없습니다.');
  const { name, userId } = req.body || {};
  const user = userId ? store.getUser(userId) : null;
  const instance = engine.createInstance(store, t, { name, initiator: user ? user.name : null });
  await store.addInstance(instance);
  res.json(instance);
}));

app.get('/api/instances/:id', wrap((req, res) => {
  const i = store.getInstance(req.params.id);
  if (!i) throw new Error('인스턴스를 찾을 수 없습니다.');
  const t = store.getTemplate(i.templateId);
  res.json({
    ...i,
    model: t ? t.model : null,
    layout: t ? layoutModel(t.model) : null,
    nodeStates: engine.nodeStates(i),
  });
}));

app.post('/api/instances/:id/tasks/:taskId/complete', wrap(async (req, res) => {
  const i = store.getInstance(req.params.id);
  if (!i) throw new Error('인스턴스를 찾을 수 없습니다.');
  const t = store.getTemplate(i.templateId);
  if (!t) throw new Error('원본 템플릿이 삭제되었습니다.');
  const { userId, decision, comment } = req.body || {};
  const user = userId ? store.getUser(userId) : null;

  const task = i.tasks.find(x => x.id === req.params.taskId);
  if (task && user && !userCanDo(user, task)) {
    throw new Error(`이 태스크는 '${task.assigneeRole}' 역할만 처리할 수 있습니다.`);
  }

  engine.completeTask(store, i, t.model, req.params.taskId, {
    user: user ? user.name : null, decision, comment,
  });
  await store.saveInstance(i);
  res.json({ ok: true, instance: { ...i, nodeStates: engine.nodeStates(i) } });
}));

// ---------- 사용자 / 할 일 ----------
function userCanDo(user, task) {
  return user.roles.includes('*') || user.roles.includes(task.assigneeRole);
}

app.get('/api/users', wrap((req, res) => res.json(store.users)));

app.post('/api/users', wrap(async (req, res) => {
  const { name, roles } = req.body || {};
  if (!name || !Array.isArray(roles) || roles.length === 0) {
    throw new Error('이름과 역할이 필요합니다.');
  }
  res.json(await store.addUser(name.trim(), roles.map(r => String(r).trim()).filter(Boolean)));
}));

app.get('/api/users/:id/tasks', wrap((req, res) => {
  const user = store.getUser(req.params.id);
  if (!user) throw new Error('사용자를 찾을 수 없습니다.');
  const items = [];
  for (const i of store.instances) {
    if (i.status !== 'running') continue;
    for (const t of i.tasks) {
      if (t.status === 'pending' && userCanDo(user, t)) {
        items.push({ ...t, instanceName: i.name, templateName: i.templateName });
      }
    }
  }
  res.json({
    tasks: items.filter(t => t.kind === 'task'),
    approvals: items.filter(t => t.kind === 'approval' || t.kind === 'decision'),
  });
}));

app.get('/api/status', wrap((req, res) => {
  res.json({ claudeAvailable: hasCredentials() });
}));

const PORT = process.env.PORT || 3000;
if (require.main === module) {
  store.init()
    .then(() => {
      app.listen(PORT, () => {
        console.log(`BPMN 그룹웨어 서버 실행 중: http://localhost:${PORT}`);
        console.log(`저장소: ${process.env.DATABASE_URL ? 'PostgreSQL' : 'JSON 파일(로컬)'}`);
        console.log(`Claude 파서: ${hasCredentials() ? '사용 가능' : '비활성(규칙 기반 파서 사용) — ANTHROPIC_API_KEY 설정 시 활성화'}`);
      });
    })
    .catch(err => {
      console.error('저장소 초기화 실패:', err.message);
      process.exit(1);
    });
}

module.exports = app;
module.exports.store = store;
