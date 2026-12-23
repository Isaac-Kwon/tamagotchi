[English](DESIGN.md) | [한국어](DESIGN.ko.md)

# DESIGN — 설계 결정과 근거

이 문서는 왜 이렇게 만들었는지를 다룬다. 무엇이 있는지는 `STRUCTURE.md`, 재현
방법은 `README.md` 참고. 각 절은 `PLAN.md`의 해당 섹션(P0–P11)을 가리키며,
실제 코드가 계획과 달라진 지점은 숨기지 않고 그대로 적는다.

## 1. 백지(blank-slate) 철학과 프롬프트 원칙 (PLAN §3, P2)

핵심 제약: SOUL.md는 거의 빈 채로 시작한다. `soul/paths.py:SOUL_SEED`는 "This
file is owned and edited only by the agent itself." 한 줄뿐이고, 취향·성격·
관심사를 어디에도 시드로 심지 않는다. 이 원칙이 프롬프트 설계 전체를 규정한다
(`soul/agent/prompts.py`).

- 성격 형용사·예시 주제 금지: `ACT_SYSTEM_PROMPT`/`REFLECT_SYSTEM_PROMPT`는
  상황과 메커니즘만 서술한다("Time passes in discrete steps. On each step you
  choose exactly one action..."). "curious한 에이전트" 같은 형용사도, "예를
  들어 코딩을 좋아한다면" 같은 예시 주제도 없음.
- 행동 목록 셔플: `soul/agent/actions.py:shuffled_actions()`가 매 스텝
  `random.shuffle`로 순서를 섞는다. 위치 편향(첫 항목을 고르는 경향) 방지
  목적. `prompts.render_action_list`는 주어진 순서를 그대로 렌더링할 뿐,
  하드코딩된 순서를 쓰지 않는다.
- 대칭적 결정 정의: `deepen`/`shelve`/`abandon`/`new` 네 가지가
  `DECISION_DEFINITIONS`에 각각 한 줄 중립 정의로만 존재한다. 어느 쪽도 "더
  나은 선택"으로 읽히지 않도록 구조를 맞춤.
- reason이 decision보다 먼저: REFLECT 응답 JSON의 필드 순서가 `{"interest",
  "interest_delta", "mood", "reason", "decision", "summary", "soul_update"}`로
  고정되어 있고, 시스템 프롬프트도 "Write your reason BEFORE stating the
  decision"이라고 명시한다. 결정부터 내놓고 이유를 사후 합리화하는 패턴을
  줄이기 위한 장치.
- interest_delta 상대 앵커: 절대 척도(1–10, 양 끝점만 앵커)만으로는 LLM
  자기평가가 6–8 사이에 뭉치는 중심화 경향이 있다. 그래서 "직전에 이 주제를
  평가했을 때보다 더/덜/비슷하게 끌리는가"(`interest_delta`:
  more/less/same/first)를 함께 묻는다. `soul/agent/context.py:_derive_thread`가
  같은 스레드의 직전 `interest`를 찾아 REFLECT
  프롬프트(`build_reflect_messages`)에 명시적 비교 기준으로 제공한다.
- soul_update 기본 false: 프롬프트가 "durable한 것이 생겼을 때만 true"로
  못박고, `loop.py`도 `soul_update.update is True`이고 내용이 비어 있지 않을
  때만 SOUL.md를 실제로 덮어쓴다.

## 2. stated vs revealed 흥미 분리 (PLAN §P0/P2)

자기 보고(stated) interest는 LLM의 긍정 편향과 confabulation에 취약할 수 있다.
그래서 행동으로 드러난(revealed) 신호는 LLM과 무관하게 저널에서 순수 함수로
파생한다(`soul/storage/journal.py:revealed_interest`).

- 스레드 지속 길이 — 같은 thread_id로 몇 스텝이 이어졌는가
- shelve 후 실제로 그 주제로 복귀했는지, 몇 번인지(returns)
- 같은 topic의 재등장 빈도(topic recurrence)

이 값은 저장하지 않고 조회 시점에 계산한다. state.json 갱신 시
`_update_revealed`가 캐시를 채우긴 하지만, 원천은 항상 저널 재계산이다.
stated와 revealed의 괴리는 숨기지 않는다. API(`/api/revealed`), UI("말과 행동"
탭), 일일 리포트 컨텍스트(`report.py:build_report_messages`)에 나란히 노출해
에이전트 스스로 자기 말과 행동의 괴리를 보게 한다.

## 3. 환경 우연성 (PLAN §P2 "환경 우연성")

같은 모델에 같은 백지 프롬프트를 주면 모델의 기본 페르소나로 수렴할 위험이
있다. 개체성을 "prior + 경로의 우연"으로 보고, 내용이 아니라 무작위 추첨으로
우연을 공급한다.

- 행동 목록 셔플(위 1절)
- 과거 노트 무작위 재부상: `context.py:_pick_serendipity_note`가
  `serendipity_rate`(기본 0.3) 확률로 `notes/*.md` 중 하나를 균등 추첨해 "a
  note you wrote before"로 컨텍스트에 넣는다. 내용으로 고르지 않고 파일
  목록에서 균등 추첨하므로 특정 주제를 편애하지 않는다.
- 관찰자 inbox: 설계상 이미 외부에서 오는 우연. 사람이 무엇을 남길지 예측할 수
  없다.

## 4. ACT/REFLECT 2-호출 분리 (PLAN §P2)

한 스텝은 두 번의 별도 LLM 호출로 이루어진다. ① ACT — 행동 선택과 수행 →
`{"action","topic","content"}`. ② REFLECT — 완성된 산출물을 보고 자기평가와
결정 → 구조화 JSON, 도구 없음. 자유 서술과 구조화 JSON을 한 호출에 섞으면
파싱이 취약해지고, 무엇보다 아직 하지 않은 행동을 미리 평가하는 것보다 완성된
산출물을 평가하는 편이 더 정직하다(`loop.py` 주석 및 PLAN P2). REFLECT에는
도구를 주지 않는다 — 평가 단계에서 위키/웹 도구를 다시 호출할 수 있으면 평가
자체가 오염될 수 있다(`knowledge/tools.py`, "REFLECT gets no tools").

## 5. 사고 과정(chain of thought) 트랜스크립트 보존 (PLAN §P2.5)

`soul/agent/llm.py:TranscriptRecorder`가 매 LLM 왕복 — 요청 messages 전문, 도구
라운드별 tool_calls와 결과, 원시 응답, `reasoning_content`/`reasoning` 필드가
있으면 그대로 — 을 `data/transcripts/<step_id>.jsonl`에 한 줄씩 append한다.
`LLMClient`와 `FakeLLM`이 동일한 recorder 인터페이스를 쓰므로 mock 모드에서도
같은 방식으로 트랜스크립트가 쌓인다. "생각을 서술하라"는 필드를 강제로 추가하지
않은 이유: 그런 필드는 프롬프트 오염이고 성능과 중립성을 해칠 수 있다.
"최소한의 명시적 근거"는 `reason` 필드가 담당한다. 열람 경로는 세 가지. ① UI
스텝 상세의 "사고 과정" 탭, ② `GET /api/step/{id}/transcript`, ③ MCP
`read_transcript(step_id)`. 트랜스크립트는 용량과 잡음 때문에 데이터 git에는
커밋하지 않는다(`paths.py:DATA_GITIGNORE`의 `transcripts/`).

## 6. 대화 선점(preemption) 프로토콜 (PLAN §P7)

에이전트 루프(동기)와 API 서버(비동기)는 별도 프로세스다. IPC를 최소화하기
위해 control 파일을 신호 버스로 재사용한다 — `state.json`과 같은 패턴.

- 시작: `POST /api/chat` 첫 메시지에서 `soul/web/chat.py:ChatManager.send`가
  `control/chat.json`을 `{active:true, session_id, started_at,
  last_message_at}`로 원자적으로 쓴다(`storage/control.py`, tmp+`os.replace`).
  대화 응답 자체는 API 서버가 SOUL.md + 최근 스텝 + 세션 턴으로 즉시 LLM을
  직접 호출해 만든다. 유저는 루프를 기다리지 않는다.
- 루프 중단: `soul/agent/preempt.py:StepController.boundary`가 ACT 호출 전, 각
  도구 라운드 사이, REFLECT 호출 전 — 즉 모든 LLM 호출 경계에서
  `control/chat.json`을 확인한다. active면 그 지점에서 멈춘다. 진행 중이던
  호출은 끝까지 완료한 뒤 멈춤.
- 상태 보존: 멈추는 순간 `control/paused_step.json`에 `{step_id, phase,
  messages_so_far, tool_rounds_done, act_result, started_at}` 스냅샷을 저장하고
  `state.status`를 `"chatting"`으로 갱신한다. 루프는 파이썬 스택 안에서 그대로
  블로킹하므로(`_check_preempt`가 `sleep`로 폴링) "복귀"는 사실 unblock 후 계속
  실행일 뿐이다. 인메모리 상태는 파괴되지 않는다. `paused_step.json`은 오직
  프로세스 재시작을 가로지르는 크래시 복구용.
- 복귀: `POST /api/chat/end` 또는 `last_message_at`이
  `chat.idle_end_seconds`(기본 180초)를 넘기면 비활성으로 전환된다. 루프는
  `chat.preempt_poll_seconds`(기본 2초) 간격으로 폴링하다가 재개한다.
  `chat.preempt_max_wait_minutes`(기본 30분)를 넘기면 대화 중이라도 일단
  재개하고 다음 경계에서 다시 양보한다. 무한 대기 방지.
- 크래시 안전: 재시작 시 `scheduler.run_scheduler`가
  `preempt.recover_paused_step`을 먼저 호출한다. 프로세스 재시작을 가로지른
  LLM 대화는 신뢰성 있게 재구성할 수 없으므로, 남은 스냅샷은 `kind:"error"`,
  `preempted:true`로 저널에 기록하고 새 스텝으로 넘어간다.
- 기록 토글: `record=false`(기본)면 세션이 API 서버 메모리에만 존재하다가
  재시작 시 사라진다. UI는 이를 "기억되지 않음"으로 정직하게 표기한다.
  `record=true`일 때만 `chat/recorded.jsonl`에 남고, 유저 메시지가 inbox를 거쳐
  다음 wake의 컨텍스트에 들어간다.

### 관찰자 여럿, 에이전트 하나 (`multiplayer`)

PLAN에는 없던 기능이다. `multiplayer.enabled`를 켜면 `soul/web/room.py`가 개인
세션 대신 하나의 공동 대화를 쓴다:

- 에이전트는 그대로 하나고 관찰자만 여럿이다. 저널, SOUL.md, 단일 쓰기 주체
  원칙은 바뀌지 않는다.
- 새로운 쓰기가 없다. 접속 정보와 공동 대화는 웹 프로세스 메모리에만 있고,
  데이터 디렉토리에는 11절이 허용한 쓰기만 일어난다.
- 선점 신호를 공유하므로 종료도 공유한다. `control/chat.json`은 세션 하나만
  담으므로 마지막 참가자가 빠질 때만 비활성화된다.
- 답은 한 번에 하나씩 만든다. 답을 쓰는 동안 온 메시지는 다음 답이 한꺼번에
  받는다. 서로의 말을 모르는 LLM 호출이 사람 수만큼 병렬로 나가지 않는다.
- 기록 여부는 보낸 사람별로 정한다. 남을 대신해 동의할 수 없기 때문이다.
- 이름은 중립적으로 다룬다. 짧은 한 줄로 정리해 `이름: ` 접두사로만 컨텍스트에
  들어가고, 누가 더 중요한지는 말하지 않는다.

## 7. 스케줄러 정책 (PLAN §P5)

`soul/agent/scheduler.py:run_scheduler`는
`check_preempt() → check_report() → run_step() → wait()`를 반복한다.

- heartbeat vs continuous: `compute_wait()`가 다음 스텝 시작 시각을 계산한다.
  heartbeat 모드는 `max(이전 스텝 시작 + heartbeat, 이전 스텝 종료 +
  min_step_gap)` — 스텝이 주기보다 오래 걸려도 스킵하거나 죽이지 않고, 최소
  간격(`min_step_gap_seconds`, 기본 60초)만 보장한다. continuous 모드는 `이전
  스텝 종료 + min_step_gap`만 적용해 끝나는 즉시 다음 스텝을 잇는다. 두 모드가
  같은 `min_step_gap_seconds` 파라미터를 공유한다.
- 스텝 타임아웃은 별도 안전망: heartbeat/continuous의 느긋한 정책과 별개로,
  `StepController`가 `step_timeout_minutes`(기본 45분) 하드 데드라인을 스텝
  내부의 LLM 호출 경계마다 검사한다(`_check_deadline`; 개별 LLM 호출 자체에도
  120초 타임아웃이 있어 데드라인 초과가 한 호출 길이 이상 밀리지 않음). 초과
  시 `StepTimeout`을 던지고, `loop.run_step`이 그때까지의 부분 산출물과
  트랜스크립트를 보존한 채 `kind:"error"`, `error:"step_timeout"`으로 기록한 뒤
  다음 스텝으로 넘어간다. 폭주(무한 도구 루프 등)의 최종 방어선이며, LLM
  장애가 아니라 작업이 길었을 뿐이므로 서킷브레이커에는 집계하지
  않는다(`scheduler.is_llm_failure`가 `error.llm_failure` 플래그로 구분).
- 서킷브레이커: `CircuitBreaker`는 연속 LLM 실패(`llm_failure: true`인 에러
  스텝)만 센다. `consecutive_error_backoff`(기본 5)회 연속 실패 시 다음 대기
  시간에 4배(`CIRCUIT_MULTIPLIER`)를 곱하고, 성공하면 즉시 원상 복귀한다. 파싱
  실패나 스텝 타임아웃은 API 장애가 아니므로 카운트에서 제외.
- 리포트 시각 체크(`report.is_due`)는 두 모드 공통으로 스텝 사이마다
  이루어지고, `Asia/Seoul` 등 `zoneinfo` 기준이다. `state.json`의
  `next_wake_at`은 항상 `compute_wait()`가 계산한 실제 다음 시작 시각을
  반영하므로 UI 카운트다운이 정확하다.
- stale 판정은 PLAN("updated_at이 기준 간격 2배 초과 시 stale")에서 달라졌다.
  `state.json`은 스텝이 끝날 때만 쓰이는데, 위의 장기 스텝 정책상 스텝은
  주기를 훌쩍 넘길 수 있다. 원래 규칙은 continuous 모드(기준 60초)에서 정상
  진행 중인 스텝을 거의 항상 stale로 오판했다. 현재
  규칙(`soul/web/api.py:stale_deadline`): `max(updated_at + 기준 간격,
  next_wake_at) + step_timeout_minutes`까지 쓰기가 없어야 stale — 살아 있는
  루프라면 하드 데드라인까지는 반드시 무언가 썼어야 할 시각을 넘겼을 때만
  죽었다고 판단한다. 같은 기준 시각을 `stale_at`으로 `/api/state`에 내려보내,
  SSE가 조용해진 뒤에도 클라이언트가 자기 시계로 stale을 뒤집을 수 있다. 죽은
  루프는 stale=true를 실어 보낼 이벤트 자체를 만들지 못하기 때문.

## 8. 샌드박스 사다리 (PLAN §P3)

`soul/agent/sandbox.py:select_backend`가 최선의 격리부터 순서대로 시도한다.

1. Linux 네이티브 — `bwrap`(`--unshare-all --die-with-parent`, 없으면
   `unshare --user --net --pid --map-root-user`). 데몬 불필요, 오버헤드 최소.
2. Docker — `docker info`가 성공할 때만. `--network none`, `--memory 256m`,
   `--pids-limit 128`. Windows에서 유일한 강격리.
3. plain subprocess — 마지막 폴백. cwd를 `data/sandbox`에 고정하고 환경변수를
   최소화하지만, 격리가 아님.

이 설계의 핵심은 정직성이다. `SandboxResult.isolated`는 subprocess 폴백에서
반드시 `False`이고, 이 값이 저널의 `sandbox_backend` 필드와 기동 로그에 그대로
남는다. 어떤 백엔드가 선택됐는지 숨기지 않는다. 이 사다리는 `code_experiment`
행동과 자작 스킬 실행(P8) 양쪽에서 공용으로 재사용된다.

## 9. 자작 스킬 수명주기 (PLAN §P8)

내장 스킬(`actions.py`/`webtools.py`)은 소스 저장소 소속이라 에이전트가
구조적으로 바꿀 수 없다(데이터 디렉토리에만 쓸 수 있으므로). 자작 스킬은 다음
수명주기를 따른다.

- 등록: ACT 도구 루프에서 `skill_write(name, description, code)`를 호출하면
  `soul/agent/skills.py:create_skill`이 이름을 slug로 검증하고,
  `soul/agent/skills.py:check_imports`(AST 파싱)로 표준 라이브러리 이외의
  import를 정적으로 거부하며, `run(params: dict) -> dict` 함수 존재를 확인한 뒤
  `manifest.json` + `skill.py`를 쓰고 데이터 git에 커밋한다. 성공하면 다음
  스텝부터 `skill:<name>`이 행동 목록에 중립적으로 나타난다.
- 실행: `skill_runner.py`가 스킬 코드를 에이전트 프로세스에 import하지 않고,
  8절의 샌드박스 사다리를 통해 별도 subprocess로 돌린다. params는 stdin JSON,
  결과는 stdout JSON(`{"output": "<markdown>"}`). 실행 직전에 import 검사를
  다시 돌리므로 등록 후 디스크에서 파일이 바뀌어도 안전하다.
- 실패 격리: 타임아웃(`skills.timeout_seconds`, 기본 20초), 예외, 비-JSON
  출력은 전부 "스킬 실패" 마크다운 결과로 변환된다. 스텝은 정상 진행되고
  루프는 죽지 않는다(`skill_runner.run_skill`은 예외를 던지지 않음). 실패마다
  `manifest.failures`가 증가하고, `skills.auto_disable_after_failures`(기본 3)
  도달 시 자동으로 `enabled:false`가 되어 커밋된다. "이 스킬이 꺼졌다"는 1회성
  알림이 `skills.drain_notices`를 통해 다음 컨텍스트에 전달되며, 고칠지 버릴지는
  에이전트의 자유로 남는다.

## 10. 스토리지 선택 근거 (PLAN §P0/P1)

JSONL(저널) + Markdown(노트/위키/리포트) + `state.json`(단일 스냅샷)이 1차
저장소이고, SQLite는 위키 검색용 파생 인덱스(`index/wiki.sqlite3`)로만 쓴다.
근거는 PLAN의 "한 디렉토리를 통째로 다른 AI에 import해 진단" 요구사항(P1) —
텍스트 파일은 사람도 AI도 그대로 읽는다. 데이터량도 애초에 작다(스텝당 몇 KB).
SQLite 인덱스는 항상 md 원본에서 전체 재빌드 가능하고(`wiki.rebuild_index`),
기동 시 mtime 불일치를 감지하면 자동 재빌드한다(`wiki.ensure_index`). 따라서
인덱스 자체는 데이터 git에 커밋하지 않는다 — 파생물이지 원본이 아니다.
sqlite3 + FTS5는 표준 라이브러리라 추가 의존성이 없다.

데이터 디렉토리 자체가 별도 git 저장소(`soul/paths.py:init_data_dir`)인 이유도
같은 진단성 요구에서 나온다. 소스 저장소와 완전히 분리되어야 `data/`만 통째로
다른 AI 컨텍스트에 넘길 수 있고, SOUL.md의 git 히스토리 자체가 diff 타임라인,
곧 "영혼의 성장사"가 된다(P1/§3). 커밋 대상은 SOUL.md, notes/, wiki/, skills/,
reports/이고, 리포트 생성 시 하루 1회 저널도 동반 커밋한다.
`state.json`/`index/`/`control/`/`logs/`/`sandbox/`/`transcripts/`/`agent.lock`은
`data/.gitignore`(`DATA_GITIGNORE`)로 명시적으로 제외된다 — 파생물이거나
휘발성이거나 머신 로컬이기 때문.

## 11. 프로세스 분리와 "쓰기 주체" 원칙 (PLAN §P5)

에이전트 루프(`run_agent.py`, 동기)와 API 서버(`run_web.py`, uvicorn 비동기)는
두 개의 별도 프로세스이고, `data/` 디렉토리만 공유한다. 근거는 장애 격리(루프가
죽어도 UI는 살아 있음), 그리고 동기 루프와 비동기 웹 동시성을 한 프로세스에
억지로 섞지 않는 단순함.

쓰기 주체는 정확히 하나로 고정된다. 데이터 디렉토리의 실질적 쓰기는 에이전트
루프 프로세스만 한다(SOUL.md, 저널, 위키, 스킬, 리포트, state.json). API 서버는
원칙적으로 읽기 전용이고 예외는 네 가지뿐이다 — inbox `pending.jsonl`
append(`storage/inbox.append_pending`), 기록 동의된 대화 `chat/recorded.jsonl`
append(`web/chatlog.py`), 선점 신호 `control/chat.json`(`storage/control.py`),
그리고 관찰자 응답 `outbox/resolutions.jsonl` append와 `outbox/attachments/`
아래 첨부 파일 생성(`storage/outbox.append_resolution`, resolve 엔드포인트).
MCP 서버(`run_mcp.py`)는 이 넷조차 쓰지 않는 완전 읽기 전용이며, 위키 인덱스도
`mode=ro` SQLite 연결로만 연다. inbox는 "웹은 append만, 에이전트는 스텝 시작 시
pending→delivered를 원자적으로 이동"하는 프로토콜로 경합을
피한다(`storage/inbox.py`, `O_CREAT|O_EXCL` 어드바이저리 락). git 커밋 경합도
같은 원칙으로 해소된다 — 데이터 git에 쓰는 프로세스가 하나뿐이므로 다중 writer
문제가 애초에 생기지 않는다. 커밋 실패 시 1회 재시도하고, 그래도 실패하면
파일은 갱신된 채로 남아 다음 커밋에 포함된다.

outbox(에이전트의 발신 요청 채널, `storage/outbox.py`)는 같은 원칙을 가장 강한
형태로 확장한다. 에이전트는 `observer_request` ACT 도구로
`outbox/requests.jsonl`에 요청을 append하고, 웹은 `outbox/resolutions.jsonl`에
응답을 append한다. 요청의 상태(`open`/`resolved`/`declined`/`ignored`)는 두
append 전용 로그를 읽기 시점에 조인해서 파생한다 — 마지막 응답 레코드가 이기고,
`reopened`는 다시 `open`으로 파생된다. 어느 프로세스도 상대의 파일을 고쳐 쓰지
않는다. 상태를 제자리에서 수정하는 설계는 웹 계층을 에이전트가 보는 상태의
rewriter로 만들기 때문에 기각했다. 에이전트는 이미 본 응답을 라인 수
커서(`outbox/seen.json` — resolutions가 append 전용이라 유효)로 추적하고, 첨부
파일은 drain 시점에 자기 `home/`으로 직접 복사한다. 웹 프로세스가 에이전트의
작업 디렉토리에 쓰는 일이 없도록 하기 위해서다. `ignored`/`reopened` 레코드는
의도적으로 에이전트에게 전달하지 않는다 — 도구 설명 자체가 "a response may
arrive later, or not"이라고만 약속한다.

## 12. 정직한 프레이밍 원칙 (PLAN §3/P11)

프로젝트 전체를 관통하는 규칙: 과장하지 않는다. 구체적으로:

- UI 상단 고정 배너: "이 존재는 자기주도적 흥미를
  시뮬레이션합니다"(`soul/web/static/index.html`).
- `record=false` 대화는 UI에 "기억되지 않음"으로 명시(6절).
- 샌드박스가 격리되지 않은 경우(plain subprocess) `isolated:false`를
  저널과 로그에 그대로 남김(8절, 9절).
- stated vs revealed 흥미의 괴리를 숨기지 않고 UI/API/리포트에 나란히
  노출(2절).
- 웹 검색에 도메인 차단 목록을 두지 않는 대신, 그 한계(광고 혼입 가능성 등)를
  README에 그대로 적음.

## 참고: 계획과 실제 구현이 갈라진 지점

- 프론트엔드 아트 소스: PLAN §P0은 "CC0 픽셀 에셋 팩(Kenney.nl 등)"을 선택으로
  명시했지만, 실제 M7 구현은 `soul/web/static/js/room_scene.js`가 Phaser의
  `Graphics.generateTexture()`로 모든 텍스처를 부팅 시 절차적으로 생성한다.
  `soul/web/static/assets/`는 의도적으로 빈 디렉토리이며, 그 안의 `README.md`가
  "richer art가 필요하면 여기에 CC0 팩을 넣고 `room_scene.js`의 `preload()`를
  교체하라"고 안내한다. 즉 CC0 에셋 팩 통합은 계획에서 언급됐지만 구현되지
  않았고, 의존성 0인 절차적 생성으로 대체됐다.
- 런타임 의존성 개수: PLAN §P0은 "`fastapi`, `uvicorn`, `httpx`, `mcp` 4개"라고
  적었지만, 실제 `requirements.txt`에는 `tzdata`가 하나 더 있다. Windows의
  `zoneinfo`가 IANA 타임존 DB를 내장하지 않아 `Asia/Seoul` 리포트
  스케줄링(P5)이 깨지는 것을 막기 위한 추가다. 계획과 모순이라기보다 계획 이후
  드러난 실무적 보완.
