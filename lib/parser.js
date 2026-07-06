'use strict';

/**
 * 규칙 기반 한국어 업무 매뉴얼 파서.
 * 자연어로 서술된 업무 매뉴얼 텍스트를 내부 프로세스 모델(JSON)로 변환한다.
 *
 * 인식 규칙:
 *  - "프로세스명: XXX"            → 프로세스 이름
 *  - "1. 업무명 (담당: 역할)"     → userTask
 *  - 승인/결재 키워드 포함 단계    → approvalTask (의사결정권자의 판단으로 분기)
 *  - 하위 불릿 "- 승인 시: ..." / "- 반려 시: ..." → 분기 대상 지정
 *      대상: "N단계(로 이동)" | "다음 단계" | "종료" | "처음(부터)"
 *  - 승인 단계에 분기 지정이 없으면 기본값: 승인→다음 단계, 반려→이전 단계
 *  - "동시에/병렬" 단계 + 일반 하위 불릿 → parallelGateway 분기 후 join
 */

const APPROVE_WORDS = ['승인', '가결', '예', '동의', 'approve', 'yes'];
const REJECT_WORDS = ['반려', '부결', '아니오', '거절', '기각', 'reject', 'no'];

function isApprovalText(text) {
  return /(승인|결재|재가|품의)\s*(요청)?\s*(\(|$)/.test(text.trim()) ||
    /(승인|결재|재가|품의)$/.test(text.trim().replace(/\s*\(담당[^)]*\)\s*$/, '').trim());
}

function isParallelText(text) {
  return /(동시에|병렬|동시\s*진행)/.test(text);
}

function extractRole(text) {
  // "(담당: 팀장)" | "(담당자: 팀장)" | "[팀장]"
  let role = null;
  let m = text.match(/[(（]\s*담당자?\s*[:：]\s*([^)）]+)[)）]/);
  if (m) {
    role = m[1].trim();
    text = text.replace(m[0], '').trim();
  } else {
    m = text.match(/\[([^\]]+)\]/);
    if (m) {
      role = m[1].trim();
      text = text.replace(m[0], '').trim();
    }
  }
  return { role, text };
}

function guessApproverRole(text) {
  // "팀장 승인" → 팀장, "대표 결재" → 대표
  const m = text.match(/^([가-힣A-Za-z0-9]{1,10})\s*(승인|결재|재가|품의)/);
  if (m) return m[1];
  return null;
}

/** 분기 대상 문자열 해석 → { kind: 'step'|'next'|'end'|'first'|'prev', step?:number } */
function parseTarget(text) {
  const t = (text || '').trim();
  if (!t || /^다음(\s*단계)?/.test(t)) return { kind: 'next' };
  if (/종료|중단|끝/.test(t)) return { kind: 'end' };
  if (/처음|첫\s*단계|최초/.test(t)) return { kind: 'first' };
  if (/이전(\s*단계)?/.test(t)) return { kind: 'prev' };
  const m = t.match(/(\d+)\s*(단계|번)/);
  if (m) return { kind: 'step', step: parseInt(m[1], 10) };
  return { kind: 'next' };
}

/** 하위 불릿이 승인/반려 조건 분기인지 판별 */
function parseConditionBullet(text) {
  // "승인 시: ...", "반려되면 ...", "승인: ..." — 접미사(시/되면 등) 또는 콜론이 반드시 필요
  const m = text.match(/^(승인|가결|예|동의|반려|부결|아니오|거절|기각)\s*(?:(?:시|되면|하면|일\s*경우|인\s*경우|의\s*경우)\s*[:：]?|[:：])\s*(.*)$/);
  if (!m) return null;
  const word = m[1];
  const decision = APPROVE_WORDS.includes(word) ? 'approve' : 'reject';
  return { decision, label: word, target: parseTarget(m[2]) };
}

function parseManual(text) {
  const lines = String(text || '').split(/\r?\n/);
  let name = '새 업무 프로세스';
  let description = '';
  const steps = []; // { num, text, role, bullets: [], conditions: [] }
  let current = null;

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;

    let m = line.match(/^(?:프로세스명|프로세스\s*이름|업무명|제목)\s*[:：]\s*(.+)$/);
    if (m) { name = m[1].trim(); continue; }

    m = line.match(/^(?:설명|개요)\s*[:：]\s*(.+)$/);
    if (m) { description = m[1].trim(); continue; }

    m = line.match(/^(\d+)\s*[.)]\s*(.+)$/);
    if (m) {
      const { role, text: cleaned } = extractRole(m[2].trim());
      current = { num: parseInt(m[1], 10), text: cleaned, role, bullets: [], conditions: [] };
      steps.push(current);
      continue;
    }

    m = line.match(/^[-•*·]\s*(.+)$/);
    if (m && current) {
      const cond = parseConditionBullet(m[1].trim());
      if (cond) current.conditions.push(cond);
      else current.bullets.push(m[1].trim());
      continue;
    }

    // 번호 없는 일반 문장은 설명으로 취급
    if (!current && !description) description = line;
  }

  if (steps.length === 0) {
    throw new Error('업무 단계를 찾지 못했습니다. "1. 업무명 (담당: 역할)" 형식으로 단계를 서술해 주세요.');
  }

  return buildModel(name, description, steps);
}

function buildModel(name, description, steps) {
  const nodes = [];
  const flows = [];
  const rolesSet = new Set();
  let fid = 0;
  const flow = (source, target, label, condition) => {
    flows.push({ id: `f${++fid}`, source, target, label: label || null, condition: condition || null });
  };

  nodes.push({ id: 'start', type: 'startEvent', name: '시작', role: null, description: null });
  nodes.push({ id: 'end', type: 'endEvent', name: '종료', role: null, description: null });

  // 각 단계의 대표 노드 id (진입 지점)
  const stepEntry = {};   // num → node id
  const stepInfo = [];    // 순서대로 { num, exitId(들), 조건분기 정보 }

  for (const s of steps) {
    const isApproval = s.conditions.length > 0 || isApprovalText(s.text);
    const isParallel = !isApproval && s.bullets.length > 0 && isParallelText(s.text);
    const baseId = `s${s.num}`;

    if (isParallel) {
      // 병렬 분기: fork → 하위 작업들 → join
      nodes.push({ id: `${baseId}_fork`, type: 'parallelGateway', name: '병렬 분기', role: null, description: s.text });
      nodes.push({ id: `${baseId}_join`, type: 'parallelJoin', name: '병렬 합류', role: null, description: null });
      s.bullets.forEach((b, i) => {
        const { role, text: btext } = extractRole(b);
        if (role) rolesSet.add(role);
        const tid = `${baseId}_p${i + 1}`;
        nodes.push({ id: tid, type: 'userTask', name: btext, role: role || s.role || '담당자', description: null });
        flow(`${baseId}_fork`, tid);
        flow(tid, `${baseId}_join`);
      });
      stepEntry[s.num] = `${baseId}_fork`;
      stepInfo.push({ num: s.num, kind: 'parallel', entry: `${baseId}_fork`, exit: `${baseId}_join` });
    } else if (isApproval) {
      const role = s.role || guessApproverRole(s.text) || '결재권자';
      rolesSet.add(role);
      nodes.push({
        id: baseId, type: 'approvalTask', name: s.text, role,
        description: s.bullets.join(' ') || null
      });
      stepEntry[s.num] = baseId;
      stepInfo.push({ num: s.num, kind: 'approval', entry: baseId, exit: baseId, conditions: s.conditions });
    } else {
      const role = s.role || '담당자';
      rolesSet.add(role);
      nodes.push({ id: baseId, type: 'userTask', name: s.text, role, description: s.bullets.join(' ') || null });
      stepEntry[s.num] = baseId;
      stepInfo.push({ num: s.num, kind: 'task', entry: baseId, exit: baseId });
    }
  }

  const resolveTarget = (target, idx) => {
    switch (target.kind) {
      case 'end': return 'end';
      case 'first': return stepInfo[0].entry;
      case 'prev': return idx > 0 ? stepInfo[idx - 1].entry : stepInfo[0].entry;
      case 'step': {
        const found = stepEntry[target.step];
        return found || (idx + 1 < stepInfo.length ? stepInfo[idx + 1].entry : 'end');
      }
      case 'next':
      default:
        return idx + 1 < stepInfo.length ? stepInfo[idx + 1].entry : 'end';
    }
  };

  flow('start', stepInfo[0].entry);

  stepInfo.forEach((info, idx) => {
    const nextId = idx + 1 < stepInfo.length ? stepInfo[idx + 1].entry : 'end';
    if (info.kind === 'approval') {
      const conds = info.conditions.length > 0 ? info.conditions : [
        { decision: 'approve', label: '승인', target: { kind: 'next' } },
        { decision: 'reject', label: '반려', target: { kind: 'prev' } },
      ];
      const seen = new Set();
      for (const c of conds) {
        if (seen.has(c.decision)) continue;
        seen.add(c.decision);
        flow(info.exit, resolveTarget(c.target, idx), c.decision === 'approve' ? '승인' : '반려', c.decision);
      }
      if (!seen.has('approve')) flow(info.exit, nextId, '승인', 'approve');
      if (!seen.has('reject')) flow(info.exit, idx > 0 ? stepInfo[idx - 1].entry : stepInfo[0].entry, '반려', 'reject');
    } else {
      flow(info.exit, nextId);
    }
  });

  return {
    name,
    description: description || null,
    roles: [...rolesSet].map((r, i) => ({ id: `role${i + 1}`, name: r })),
    nodes,
    flows,
  };
}

/** 모델 무결성 검증 + 정규화 (Claude 파서 출력에도 사용) */
function validateModel(model) {
  if (!model || !Array.isArray(model.nodes) || !Array.isArray(model.flows)) {
    throw new Error('프로세스 모델 형식이 올바르지 않습니다.');
  }
  const ids = new Set(model.nodes.map(n => n.id));
  if (ids.size !== model.nodes.length) throw new Error('노드 id가 중복되었습니다.');
  for (const f of model.flows) {
    if (!ids.has(f.source) || !ids.has(f.target)) {
      throw new Error(`흐름 ${f.id}의 source/target 노드를 찾을 수 없습니다.`);
    }
  }
  if (!model.nodes.some(n => n.type === 'startEvent')) throw new Error('startEvent가 없습니다.');
  if (!model.nodes.some(n => n.type === 'endEvent')) throw new Error('endEvent가 없습니다.');
  if (!Array.isArray(model.roles)) {
    const set = new Set(model.nodes.map(n => n.role).filter(Boolean));
    model.roles = [...set].map((r, i) => ({ id: `role${i + 1}`, name: r }));
  }
  return model;
}

module.exports = { parseManual, validateModel };
