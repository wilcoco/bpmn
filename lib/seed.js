'use strict';

const SEED_USERS = [
  { id: 'u1', name: '김요청', roles: ['구매요청자', '담당자'] },
  { id: 'u2', name: '박팀장', roles: ['팀장'] },
  { id: 'u3', name: '이구매', roles: ['구매팀', '담당자'] },
  { id: 'u4', name: '최대표', roles: ['대표', '결재권자'] },
  { id: 'u5', name: '관리자', roles: ['*'] },
];

module.exports = { SEED_USERS };
