# BPMN 업무 그룹웨어

자연어로 서술한 **업무 매뉴얼**을 **BPMN 기반 업무 프로세스**로 자동 도출하고,
그 프로세스를 **템플릿**으로 저장하여 **실제 업무가 돌아가는 협업 그룹웨어**로 운영하는 시스템입니다.

핵심 개념: **템플릿 운영이 곧 업무 운영입니다.**
BPMN의 분기(gateway)가 의사결정권자의 판단에 의해 갈라지는 경우, 그룹웨어에서는 해당 역할의
**결재함에 승인/반려 태스크**가 생성되고, 결재 결과에 따라 프로세스가 실제로 분기됩니다.

## 실행 방법

```bash
npm install
npm start          # http://localhost:3000
npm test           # 파서/엔진/BPMN 내보내기 테스트
```

Claude AI 파서를 사용하려면 (선택):

```bash
export ANTHROPIC_API_KEY=sk-ant-...
npm start
```

API 키가 없으면 규칙 기반 파서로 자동 폴백합니다.

## Railway 배포 (PostgreSQL)

1. Railway 대시보드 → **New Project → Deploy from GitHub repo** → 이 저장소 선택.
   `railway.json`이 빌드/시작/헬스체크를 자동 구성합니다.
2. 프로젝트 캔버스에서 **+ New → Database → Add PostgreSQL** 로 Postgres 서비스를 추가합니다.
3. 앱 서비스 → **Variables** 에 다음을 추가합니다:
   - `DATABASE_URL` = `${{Postgres.DATABASE_URL}}`  ← Postgres 서비스 참조(Reference)로 연결
   - `ANTHROPIC_API_KEY` (선택) — Claude AI 파서 활성화
4. Settings → Networking → **Generate Domain** 으로 공개 URL을 발급받습니다.

`PORT` 는 Railway가 자동 주입합니다. 앱은 첫 기동 시 테이블(`app_docs`, `app_meta`)을
자동 생성하고 기본 사용자를 시드하므로 별도 마이그레이션이 필요 없습니다.

### 저장소 동작 방식

| 환경 | 조건 | 저장소 |
|---|---|---|
| 운영 (Railway) | `DATABASE_URL` 설정됨 | PostgreSQL (`lib/pg-store.js`) |
| 로컬 개발/테스트 | `DATABASE_URL` 없음 | JSON 파일 `data/db.json` (`lib/file-store.js`) |

외부(공개) Postgres URL처럼 TLS가 필요한 경우 URL에 `sslmode=require`가 포함되어 있으면
자동으로 SSL을 사용합니다(또는 `PGSSL=require` 설정). Railway 내부 네트워크
(`postgres.railway.internal`)는 SSL 없이 동작합니다.

## 업무 매뉴얼 작성 규칙 (규칙 기반 파서)

```
프로세스명: 구매 요청 프로세스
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
6. 완료 보고 (담당: 구매요청자)
```

| 표현 | 해석 |
|---|---|
| `1. 업무명 (담당: 역할)` | 사용자 업무(userTask) — 해당 역할의 **내 할 일**에 생성 |
| `승인`/`결재` 키워드 포함 단계 | 결재 업무(approvalTask) — 해당 역할의 **결재함**에 생성 |
| `- 승인 시: ...` / `- 반려 시: ...` | 결재 결과에 따른 분기 대상 (`N단계로 이동`, `다음 단계`, `종료`, `처음`) |
| 분기 미지정 결재 | 기본값: 승인→다음 단계, 반려→이전 단계 |
| `동시에`/`병렬` 단계 + 하위 불릿 | 병렬 분기(parallelGateway) 후 합류 |

Claude AI 파서를 사용하면 위 형식을 지키지 않은 자유로운 서술("만약 금액이 100만원을 넘으면
대표 결재를 받는다" 등)도 조건 분기(exclusiveGateway)까지 포함해 분석합니다.

## 동작 흐름

1. **프로세스 설계** — 매뉴얼 입력 → BPMN 다이어그램 미리보기 → 템플릿 저장
2. **업무 시작** — 템플릿에서 인스턴스 생성 → 첫 단계 담당 역할에게 할 일 생성
3. **업무 수행** — 각 사용자는 *내 할 일*에서 완료 처리, *결재함*에서 승인/반려
4. **자동 분기** — 승인 → 다음 단계 진행 / 반려 → 매뉴얼에 정의된 단계로 회귀 또는 종료
5. **모니터링** — *진행 중인 업무*에서 다이어그램 위 실시간 진행 상태(완료=녹색, 대기=파랑)와 이력 확인
6. **BPMN 내보내기** — 표준 BPMN 2.0 XML(다이어그램 포함)로 다운로드, Camunda Modeler 등에서 열람 가능

## 구조

```
server.js              Express API 서버
lib/parser.js          규칙 기반 한국어 매뉴얼 파서
lib/claude-parser.js   Claude API(structured outputs) 기반 파서
lib/engine.js          워크플로 실행 엔진 (태스크/결재 생성, 승인·반려 분기, 병렬 처리)
lib/layout.js          다이어그램 자동 레이아웃
lib/bpmn-xml.js        BPMN 2.0 XML 내보내기 (approvalTask → userTask+gateway 전개)
lib/store.js           JSON 파일 저장소 (data/db.json)
public/                그룹웨어 SPA (설계/템플릿/인스턴스/할일/결재함/사용자)
test/                  파서·엔진·XML 테스트 (node --test)
```

## 프로세스 모델 (내부 JSON)

```json
{
  "name": "구매 요청 프로세스",
  "roles": [{ "id": "role1", "name": "팀장" }],
  "nodes": [
    { "id": "s2", "type": "approvalTask", "name": "팀장 승인", "role": "팀장" }
  ],
  "flows": [
    { "id": "f3", "source": "s2", "target": "s3", "label": "승인", "condition": "approve" },
    { "id": "f4", "source": "s2", "target": "s1", "label": "반려", "condition": "reject" }
  ]
}
```

노드 유형: `startEvent` `endEvent` `userTask` `approvalTask` `exclusiveGateway`(판단 분기 —
담당자가 분기 선택 태스크로 처리) `parallelGateway` `parallelJoin`
