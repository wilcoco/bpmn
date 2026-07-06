'use strict';

/**
 * Claude API 기반 자연어 매뉴얼 파서.
 * structured outputs(output_config.format: json_schema)로 프로세스 모델 JSON을 강제한다.
 * ANTHROPIC_API_KEY(또는 ANTHROPIC_AUTH_TOKEN)가 설정된 경우에만 사용되며,
 * 실패 시 호출측(server.js)에서 규칙 기반 파서로 폴백한다.
 */

const { validateModel } = require('./parser');

const MODEL_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'description', 'roles', 'nodes', 'flows'],
  properties: {
    name: { type: 'string' },
    description: { type: ['string', 'null'] },
    roles: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'name'],
        properties: { id: { type: 'string' }, name: { type: 'string' } },
      },
    },
    nodes: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'type', 'name', 'role', 'description'],
        properties: {
          id: { type: 'string' },
          type: {
            type: 'string',
            enum: ['startEvent', 'endEvent', 'userTask', 'approvalTask',
              'exclusiveGateway', 'parallelGateway', 'parallelJoin'],
          },
          name: { type: 'string' },
          role: { type: ['string', 'null'] },
          description: { type: ['string', 'null'] },
        },
      },
    },
    flows: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'source', 'target', 'label', 'condition'],
        properties: {
          id: { type: 'string' },
          source: { type: 'string' },
          target: { type: 'string' },
          label: { type: ['string', 'null'] },
          condition: { type: ['string', 'null'] },
        },
      },
    },
  },
};

const SYSTEM_PROMPT = `당신은 업무 프로세스 분석 전문가입니다. 사용자가 자연어로 서술한 업무 매뉴얼을 BPMN 기반 프로세스 모델(JSON)로 변환합니다.

규칙:
- 반드시 startEvent 1개(id: "start")와 endEvent 1개 이상을 포함합니다.
- 사람이 수행하는 일반 업무는 userTask로, 승인/결재/의사결정이 필요한 단계는 approvalTask로 만듭니다.
- approvalTask의 나가는 흐름(flow)에는 condition을 "approve" 또는 "reject"로 지정하고 label을 "승인"/"반려"로 붙입니다. approve와 reject 흐름을 모두 만들어야 합니다.
- 승인 외의 조건 분기(예: 금액 기준)는 exclusiveGateway를 만들고, 나가는 각 flow의 condition/label에 조건 내용을 적습니다. exclusiveGateway에는 판단할 role을 지정합니다(명시가 없으면 직전 담당자).
- 동시에 진행되는 업무는 parallelGateway(분기)와 parallelJoin(합류) 쌍으로 표현합니다.
- 각 userTask/approvalTask에는 반드시 role(담당 역할)을 지정합니다. 매뉴얼에서 유추하되 불명확하면 "담당자"로 합니다.
- node id는 "start", "end", "t1", "t2", "g1" 같은 짧은 영숫자로, flow id는 "f1", "f2"...로 만듭니다.
- 매뉴얼에 반려 시 되돌아갈 단계가 명시되면 그 단계로의 flow를 만들고, 명시가 없으면 직전 단계로 되돌립니다.
- 노드 name은 매뉴얼의 표현을 살려 간결한 한국어로 작성합니다.`;

function hasCredentials() {
  return Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
}

async function parseManualWithClaude(text) {
  const Anthropic = require('@anthropic-ai/sdk');
  const client = new Anthropic();

  const response = await client.messages.create({
    model: 'claude-opus-4-8',
    max_tokens: 16000,
    system: SYSTEM_PROMPT,
    output_config: {
      format: { type: 'json_schema', schema: MODEL_SCHEMA },
    },
    messages: [
      {
        role: 'user',
        content: `다음 업무 매뉴얼을 프로세스 모델 JSON으로 변환하세요.\n\n<manual>\n${text}\n</manual>`,
      },
    ],
  });

  if (response.stop_reason === 'refusal') {
    throw new Error('Claude가 요청을 거부했습니다.');
  }
  const textBlock = response.content.find(b => b.type === 'text');
  if (!textBlock) throw new Error('Claude 응답에서 결과를 찾지 못했습니다.');
  const model = JSON.parse(textBlock.text);
  return validateModel(model);
}

module.exports = { parseManualWithClaude, hasCredentials };
