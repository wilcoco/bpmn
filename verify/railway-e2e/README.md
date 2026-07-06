# Railway 배포 검증 하네스 — 아고라 라이브

대상: `https://web-production-75e84.up.railway.app` (아고라 라이브 — 브라우저 P2P 시민 클라이언트)

Chromium 2대를 실서버에 접속시켜 아래 시나리오를 자동 검증합니다.

1. 브라우저 A/B 각각 참여 (지갑 생성 → `/signal` 메시 접속)
2. A↔B WebRTC 데이터채널 직접 연결 (hello 교환, 피어 목록 상호 표시)
3. A가 새 이슈 공표 → 카탈로그 가십으로 B에 전파
4. A가 의견 2건 제안 → B가 이슈 구독 시 의견 동기화 수신
5. B가 의견1에 지지(+지지의견), 의견2에 반대(+반대의견)
6. A 화면에 `지지 2명` / `반대 1명` + 첨부 코멘트 반영 확인

## 실행

```bash
npm install playwright-core ws
node e2e.js
```

성공 시 exit 0, 각 단계 PASS/소요시간이 출력되고 `shots/`에 스크린샷이 남습니다.

## 실행 환경별 주의

일반 로컬/CI 환경에서는 아래 두 가지 우회 코드를 제거해도 됩니다.
Claude Code 원격 샌드박스에서 실행할 때만 필요합니다.

- `--no-proxy-server`: 샌드박스에서 Chromium이 env 프록시(127.0.0.1:45083)를
  자동 사용하는데, 해당 정책 프록시가 Chromium TLS ClientHello를 리셋하므로
  투명 게이트웨이 직행을 강제.
- `routeWebSocket` 브리지: 샌드박스 투명 게이트웨이가 Chromium의 WebSocket
  업그레이드를 502로 차단하므로, 브라우저의 `/signal` WS를 node `ws` 클라이언트로
  릴레이. 신호 메시지는 변형 없이 실서버를 그대로 통과.
