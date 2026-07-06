'use strict';

// ===================== 공통 =====================
const $ = sel => document.querySelector(sel);
const api = async (url, opts = {}) => {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || '요청 실패');
  return data;
};
const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

let currentUser = null;
let parsedResult = null; // { model, parsedBy, layout }

const SAMPLE = `프로세스명: 구매 요청 프로세스
설명: 물품 구매 요청부터 발주까지의 표준 업무 절차

1. 구매 요청서 작성 (담당: 구매요청자)
2. 팀장 승인 (담당: 팀장)
   - 승인 시: 다음 단계
   - 반려 시: 1단계로 이동
3. 금액 및 예산 검토 (담당: 구매팀)
4. 대표 결재 (담당: 대표)
   - 승인 시: 다음 단계
   - 반려 시: 종료
5. 동시에 진행
   - 발주 처리 (담당: 구매팀)
   - 예산 반영 (담당: 구매팀)
6. 완료 보고 (담당: 구매요청자)`;

// ===================== SVG 다이어그램 렌더러 =====================
function wrapText(text, maxChars) {
  const words = String(text).split(/\s+/);
  const lines = [];
  let line = '';
  for (const w of words) {
    if ((line + ' ' + w).trim().length > maxChars && line) { lines.push(line); line = w; }
    else line = (line + ' ' + w).trim();
  }
  if (line) lines.push(line);
  return lines.slice(0, 3);
}

function renderDiagram(model, layout, nodeStates = {}) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'bpmn');
  svg.setAttribute('width', layout.width);
  svg.setAttribute('height', layout.height);
  svg.setAttribute('viewBox', `0 0 ${layout.width} ${layout.height}`);

  // 화살표 마커
  svg.innerHTML = `<defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5"
    markerWidth="7" markerHeight="7" orient="auto-start-reverse">
    <path d="M 0 0 L 10 5 L 0 10 z" fill="#64748b"/></marker></defs>`;

  const nodeById = Object.fromEntries(model.nodes.map(n => [n.id, n]));

  // 간선
  for (const f of model.flows) {
    const pts = layout.edges[f.id];
    if (!pts) continue;
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' '));
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', f.condition === 'reject' ? '#dc2626' : f.condition === 'approve' ? '#16a34a' : '#64748b');
    path.setAttribute('stroke-width', '1.6');
    path.setAttribute('marker-end', 'url(#arrow)');
    if (f.condition === 'reject') path.setAttribute('stroke-dasharray', '5 3');
    svg.appendChild(path);
    if (f.label) {
      const mid = pts[Math.floor(pts.length / 2) - (pts.length > 2 ? 1 : 0)];
      const mid2 = pts[Math.floor(pts.length / 2)];
      const lx = (mid.x + mid2.x) / 2, ly = (mid.y + mid2.y) / 2;
      const t = document.createElementNS(ns, 'text');
      t.setAttribute('x', lx); t.setAttribute('y', ly - 5);
      t.setAttribute('text-anchor', 'middle'); t.setAttribute('font-size', '11');
      t.setAttribute('fill', f.condition === 'reject' ? '#dc2626' : '#16a34a');
      t.setAttribute('font-weight', '600');
      t.textContent = f.label;
      svg.appendChild(t);
    }
  }

  // 노드
  for (const n of model.nodes) {
    const p = layout.nodes[n.id];
    if (!p) continue;
    const g = document.createElementNS(ns, 'g');
    const state = nodeStates[n.id];
    if (state === 'active') g.setAttribute('class', 'node-active');

    const fillDone = '#dcfce7', strokeDone = '#16a34a';
    let fill = '#ffffff', stroke = '#475569';
    if (state === 'done') { fill = fillDone; stroke = strokeDone; }
    if (state === 'active') { fill = '#dbeafe'; }

    if (n.type === 'startEvent' || n.type === 'endEvent') {
      const c = document.createElementNS(ns, 'circle');
      c.setAttribute('cx', p.x + p.w / 2); c.setAttribute('cy', p.y + p.h / 2);
      c.setAttribute('r', p.w / 2);
      c.setAttribute('fill', n.type === 'startEvent' ? '#dcfce7' : '#fee2e2');
      c.setAttribute('stroke', n.type === 'startEvent' ? '#16a34a' : '#dc2626');
      c.setAttribute('stroke-width', n.type === 'endEvent' ? '3' : '1.6');
      g.appendChild(c);
      const t = document.createElementNS(ns, 'text');
      t.setAttribute('x', p.x + p.w / 2); t.setAttribute('y', p.y + p.h + 14);
      t.setAttribute('text-anchor', 'middle'); t.setAttribute('font-size', '11');
      t.setAttribute('fill', '#475569');
      t.textContent = n.name;
      g.appendChild(t);
    } else if (n.type.includes('Gateway') || n.type === 'parallelJoin') {
      const cx = p.x + p.w / 2, cy = p.y + p.h / 2, r = p.w / 2;
      const d = document.createElementNS(ns, 'path');
      d.setAttribute('d', `M ${cx} ${cy - r} L ${cx + r} ${cy} L ${cx} ${cy + r} L ${cx - r} ${cy} Z`);
      d.setAttribute('fill', state === 'done' ? fillDone : '#fef9c3');
      d.setAttribute('stroke', state === 'done' ? strokeDone : '#ca8a04');
      d.setAttribute('stroke-width', '1.6');
      g.appendChild(d);
      const sym = document.createElementNS(ns, 'text');
      sym.setAttribute('x', cx); sym.setAttribute('y', cy + 6);
      sym.setAttribute('text-anchor', 'middle'); sym.setAttribute('font-size', '17');
      sym.setAttribute('font-weight', '700'); sym.setAttribute('fill', '#92400e');
      sym.textContent = n.type === 'exclusiveGateway' ? '×' : '+';
      g.appendChild(sym);
      if (n.name && n.type === 'exclusiveGateway') {
        const t = document.createElementNS(ns, 'text');
        t.setAttribute('x', cx); t.setAttribute('y', p.y - 6);
        t.setAttribute('text-anchor', 'middle'); t.setAttribute('font-size', '11');
        t.setAttribute('fill', '#475569');
        t.textContent = n.name;
        g.appendChild(t);
      }
    } else {
      // userTask / approvalTask
      const isApproval = n.type === 'approvalTask';
      const rect = document.createElementNS(ns, 'rect');
      rect.setAttribute('x', p.x); rect.setAttribute('y', p.y);
      rect.setAttribute('width', p.w); rect.setAttribute('height', p.h);
      rect.setAttribute('rx', '10');
      rect.setAttribute('fill', state ? fill : (isApproval ? '#fff7ed' : '#ffffff'));
      rect.setAttribute('stroke', state === 'done' ? strokeDone : (isApproval ? '#ea580c' : '#475569'));
      rect.setAttribute('stroke-width', '1.6');
      g.appendChild(rect);

      const lines = wrapText((isApproval ? '🖋 ' : '') + n.name, 11);
      lines.forEach((line, i) => {
        const t = document.createElementNS(ns, 'text');
        t.setAttribute('x', p.x + p.w / 2);
        t.setAttribute('y', p.y + 22 + i * 15 - (lines.length - 1) * 4);
        t.setAttribute('text-anchor', 'middle'); t.setAttribute('font-size', '12');
        t.setAttribute('font-weight', '600'); t.setAttribute('fill', '#1f2937');
        t.textContent = line;
        g.appendChild(t);
      });
      if (n.role) {
        const rt = document.createElementNS(ns, 'text');
        rt.setAttribute('x', p.x + p.w / 2); rt.setAttribute('y', p.y + p.h - 8);
        rt.setAttribute('text-anchor', 'middle'); rt.setAttribute('font-size', '10.5');
        rt.setAttribute('fill', isApproval ? '#ea580c' : '#2563eb');
        rt.textContent = `👤 ${n.role}`;
        g.appendChild(rt);
      }
    }
    svg.appendChild(g);
  }
  return svg;
}

// ===================== 탭 =====================
document.querySelectorAll('nav#tabs button').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('nav#tabs button').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
    btn.classList.add('active');
    $(`#tab-${btn.dataset.tab}`).classList.add('active');
    refreshTab(btn.dataset.tab);
  });
});

function refreshTab(tab) {
  if (tab === 'templates') loadTemplates();
  if (tab === 'instances') loadInstances();
  if (tab === 'inbox' || tab === 'approvals') loadInbox();
  if (tab === 'users') loadUsers();
}

// ===================== 사용자 =====================
async function loadUserSelect() {
  const users = await api('/api/users');
  const sel = $('#userSelect');
  sel.innerHTML = users.map(u =>
    `<option value="${u.id}">${esc(u.name)} (${esc(u.roles.join(', '))})</option>`).join('');
  if (!currentUser || !users.find(u => u.id === currentUser.id)) currentUser = users[0];
  sel.value = currentUser.id;
  sel.onchange = () => {
    currentUser = users.find(u => u.id === sel.value);
    loadInbox();
  };
  loadInbox();
}

async function loadUsers() {
  const users = await api('/api/users');
  $('#userList').innerHTML = users.map(u => `
    <div class="card">
      <h4>${esc(u.name)}</h4>
      <div class="roles">${u.roles.map(r => `<span>${esc(r)}</span>`).join('')}</div>
    </div>`).join('');
}

$('#btnAddUser').addEventListener('click', async () => {
  try {
    await api('/api/users', { method: 'POST', body: {
      name: $('#newUserName').value,
      roles: $('#newUserRoles').value.split(',').map(s => s.trim()).filter(Boolean),
    }});
    $('#newUserName').value = ''; $('#newUserRoles').value = '';
    await loadUsers(); await loadUserSelect();
  } catch (e) { alert(e.message); }
});

// ===================== 설계 =====================
$('#manualText').value = SAMPLE;

$('#btnParse').addEventListener('click', async () => {
  $('#parseError').textContent = '';
  $('#btnParse').disabled = true;
  $('#btnParse').textContent = '분석 중...';
  try {
    const engineChoice = $('#parseEngine').value;
    parsedResult = await api('/api/parse', { method: 'POST', body: {
      text: $('#manualText').value,
      engine: engineChoice === 'auto' ? undefined : engineChoice,
    }});
    $('#parsedBy').textContent = parsedResult.parsedBy === 'claude' ? 'Claude AI 분석' : '규칙 기반 분석';
    const box = $('#previewDiagram');
    box.innerHTML = '';
    box.appendChild(renderDiagram(parsedResult.model, parsedResult.layout));
    $('#btnSaveTemplate').disabled = false;
  } catch (e) {
    $('#parseError').textContent = e.message;
  } finally {
    $('#btnParse').disabled = false;
    $('#btnParse').textContent = '프로세스 도출 →';
  }
});

$('#btnSaveTemplate').addEventListener('click', async () => {
  if (!parsedResult) return;
  try {
    const t = await api('/api/templates', { method: 'POST', body: {
      model: parsedResult.model,
      sourceText: $('#manualText').value,
      parsedBy: parsedResult.parsedBy,
    }});
    alert(`템플릿 "${t.model.name}" 저장 완료. 템플릿 탭에서 업무를 시작할 수 있습니다.`);
    document.querySelector('button[data-tab="templates"]').click();
  } catch (e) { alert(e.message); }
});

// ===================== 템플릿 =====================
async function loadTemplates() {
  const list = await api('/api/templates');
  const box = $('#templateList');
  if (list.length === 0) {
    box.innerHTML = '<div class="empty">저장된 템플릿이 없습니다. [프로세스 설계] 탭에서 만들어 보세요.</div>';
    $('#templateDetail').innerHTML = '';
    return;
  }
  box.innerHTML = list.map(t => `
    <div class="card">
      <h4>${esc(t.name)}</h4>
      <div class="meta">${esc(t.description || '')}<br>
        단계 ${t.steps}개 · ${t.parsedBy === 'claude' ? 'AI 분석' : '규칙 분석'} · ${new Date(t.createdAt).toLocaleDateString('ko-KR')}</div>
      <div class="roles">${t.roles.map(r => `<span>${esc(r.name)}</span>`).join('')}</div>
      <div class="row">
        <button class="primary small" data-start="${t.id}">▶ 업무 시작</button>
        <button class="small" data-view="${t.id}">다이어그램</button>
        <a href="/api/templates/${t.id}/bpmn"><button class="small">BPMN 다운로드</button></a>
        <button class="small" data-del="${t.id}">삭제</button>
      </div>
    </div>`).join('');

  box.querySelectorAll('[data-start]').forEach(b => b.onclick = async () => {
    const name = prompt('업무(인스턴스) 이름을 입력하세요', '');
    try {
      const inst = await api(`/api/templates/${b.dataset.start}/instances`, {
        method: 'POST', body: { name: name || undefined, userId: currentUser?.id },
      });
      alert(`업무 "${inst.name}" 이(가) 시작되었습니다. 담당자의 할 일/결재함에 태스크가 생성되었습니다.`);
      document.querySelector('button[data-tab="instances"]').click();
    } catch (e) { alert(e.message); }
  });
  box.querySelectorAll('[data-view]').forEach(b => b.onclick = async () => {
    const t = await api(`/api/templates/${b.dataset.view}`);
    const d = $('#templateDetail');
    d.innerHTML = `<div class="detail-box"><h3>${esc(t.model.name)}</h3><div class="diagram-box"></div></div>`;
    d.querySelector('.diagram-box').appendChild(renderDiagram(t.model, t.layout));
    d.scrollIntoView({ behavior: 'smooth' });
  });
  box.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
    if (!confirm('템플릿을 삭제할까요?')) return;
    await api(`/api/templates/${b.dataset.del}`, { method: 'DELETE' });
    loadTemplates();
  });
}

// ===================== 인스턴스 =====================
async function loadInstances() {
  const list = await api('/api/instances');
  const box = $('#instanceList');
  if (list.length === 0) {
    box.innerHTML = '<div class="empty">진행 중인 업무가 없습니다. 템플릿에서 [▶ 업무 시작]을 눌러 보세요.</div>';
    $('#instanceDetail').innerHTML = '';
    return;
  }
  box.innerHTML = [...list].reverse().map(i => `
    <div class="card status-${i.status}">
      <h4>${esc(i.name)}</h4>
      <div class="meta">${esc(i.templateName)} · ${i.status === 'running' ? '🔵 진행 중' : '✅ 완료'}<br>
        ${i.pendingTasks.map(t => `대기: ${esc(t.name)} (${esc(t.assigneeRole)})`).join('<br>') || ''}</div>
      <button class="small" data-view="${i.id}">진행 현황 보기</button>
    </div>`).join('');

  box.querySelectorAll('[data-view]').forEach(b => b.onclick = () => showInstance(b.dataset.view));
}

async function showInstance(id) {
  const i = await api(`/api/instances/${id}`);
  const d = $('#instanceDetail');
  const historyHtml = i.history.map(h => `
    <li><span class="time">${new Date(h.at).toLocaleString('ko-KR')}</span>
      ${esc(eventLabel(h.event))}${h.detail ? ' — ' + esc(h.detail) : ''}</li>`).join('');
  d.innerHTML = `
    <div class="detail-box">
      <h3>${esc(i.name)} <span class="tag">${i.status === 'running' ? '진행 중' : '완료'}</span></h3>
      <div class="diagram-box"></div>
      <h3>진행 이력</h3>
      <ul class="history">${historyHtml}</ul>
    </div>`;
  if (i.model && i.layout) {
    d.querySelector('.diagram-box').appendChild(renderDiagram(i.model, i.layout, i.nodeStates));
  }
  d.scrollIntoView({ behavior: 'smooth' });
}

function eventLabel(e) {
  return {
    'started': '프로세스 시작', 'task-created': '할 일 생성', 'task-done': '업무 완료',
    'approved': '✅ 승인', 'rejected': '⛔ 반려', 'decided': '분기 선택',
    'parallel-fork': '병렬 분기', 'parallel-join': '병렬 합류',
    'reached-end': '종료 지점 도달', 'completed': '🎉 프로세스 완료',
  }[e] || e;
}

// ===================== 내 할 일 / 결재함 =====================
async function loadInbox() {
  if (!currentUser) return;
  const data = await api(`/api/users/${currentUser.id}/tasks`);
  $('#inboxCount').textContent = data.tasks.length || '';
  $('#approvalCount').textContent = data.approvals.length || '';

  $('#inboxList').innerHTML = data.tasks.length === 0
    ? '<div class="empty">처리할 업무가 없습니다.</div>'
    : data.tasks.map(t => `
      <div class="task-item kind-task">
        <div class="info"><b>${esc(t.name)}</b>
          <div class="sub">${esc(t.instanceName)} · 역할: ${esc(t.assigneeRole)} · ${new Date(t.createdAt).toLocaleString('ko-KR')}</div>
        </div>
        <div class="actions">
          <input class="comment" placeholder="메모 (선택)">
          <button class="primary" data-done="${t.instanceId}|${t.id}">완료 처리</button>
        </div>
      </div>`).join('');

  $('#approvalList').innerHTML = data.approvals.length === 0
    ? '<div class="empty">대기 중인 결재가 없습니다.</div>'
    : data.approvals.map(t => t.kind === 'approval' ? `
      <div class="task-item kind-approval">
        <div class="info"><b>🖋 ${esc(t.name)}</b>
          <div class="sub">${esc(t.instanceName)} · 결재 역할: ${esc(t.assigneeRole)} · ${new Date(t.createdAt).toLocaleString('ko-KR')}</div>
        </div>
        <div class="actions">
          <input class="comment" placeholder="결재 의견 (선택)">
          <button class="approve" data-approve="${t.instanceId}|${t.id}">승인</button>
          <button class="reject" data-reject="${t.instanceId}|${t.id}">반려</button>
        </div>
      </div>` : `
      <div class="task-item kind-decision">
        <div class="info"><b>◇ ${esc(t.name)} (분기 선택)</b>
          <div class="sub">${esc(t.instanceName)} · 판단 역할: ${esc(t.assigneeRole)}</div>
        </div>
        <div class="actions">
          <select class="decision-select">${(t.options || []).map(o =>
            `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join('')}</select>
          <button class="primary" data-decide="${t.instanceId}|${t.id}">선택 확정</button>
        </div>
      </div>`).join('');

  const complete = async (ref, decision, commentEl) => {
    const [instanceId, taskId] = ref.split('|');
    try {
      await api(`/api/instances/${instanceId}/tasks/${taskId}/complete`, {
        method: 'POST',
        body: { userId: currentUser.id, decision, comment: commentEl ? commentEl.value : undefined },
      });
      loadInbox();
      if ($('#tab-instances').classList.contains('active')) loadInstances();
    } catch (e) { alert(e.message); }
  };

  document.querySelectorAll('[data-done]').forEach(b => b.onclick = () =>
    complete(b.dataset.done, undefined, b.parentElement.querySelector('.comment')));
  document.querySelectorAll('[data-approve]').forEach(b => b.onclick = () =>
    complete(b.dataset.approve, 'approve', b.parentElement.querySelector('.comment')));
  document.querySelectorAll('[data-reject]').forEach(b => b.onclick = () =>
    complete(b.dataset.reject, 'reject', b.parentElement.querySelector('.comment')));
  document.querySelectorAll('[data-decide]').forEach(b => b.onclick = () =>
    complete(b.dataset.decide, b.parentElement.querySelector('.decision-select').value, null));
}

// 주기적으로 할 일 갱신 (간이 실시간)
setInterval(() => {
  if (currentUser) loadInbox();
}, 10000);

// ===================== 초기화 =====================
loadUserSelect();
