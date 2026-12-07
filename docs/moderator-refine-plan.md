# 모더레이터 개선안: "합의점 찾기"와 "투표 만들기"

브랜치: `fix/moderator_logic_refine`
근거 자료: 사용자 테스트 3회(UT1 학부생, UT2 재원 조 게임 기획, UT3 지혜 조 대학원생), TA DPM4 피드백

> **이 문서는 계획이에요.** 실제로 구현된 로직과 계획과 달라진 점은 [`moderator-current-logic.md`](moderator-current-logic.md)를 보세요.

---

## 0. 한눈에 보기

| | 지금 | 바꿀 방향 | 고칠 피드백 |
|---|---|---|---|
| **1. 합의점 찾기** | 누가 "~하자"라고 **제안**하면 바로 투표가 열림 | **제안 + 다른 사람의 수용 + 대화가 잠깐 멈춤**이 모두 있어야 투표가 열림 | "너무 자주 끼어든다" (UT1, UT2-B, UT3) |
| **2. 투표 만들기** | 채팅에 **이미 드러난** 다른 해석 하나만 물음. 없으면 "이대로 이해했나요?" | **누가 / 누구에게 / 무엇을 / 얼마나 / 언제** 칸을 채워 보고, 비어 있는 칸(특히 "누가")을 물음 | "중요한 걸 못 잡는다" (TA, UT2) |
| **3. 투표 개수와 미응답** | 대기열 무제한, 한 명이 안 답하면 투표가 안 닫히거나 실패 처리, 닫힌 카드도 펼쳐진 채 남음 | **한 번에 1개 + 대기 1개 + 회의당 예산**, **2분 마감 + 정족수**, 닫힌 카드는 한 줄로 접기 | "투표가 쌓인다", "안 답한 사람 때문에 UI가 막힌다" (UT1, UT3, 팀 관찰) |

한 문장으로 요약하면 이래요.
> **투표는 덜 열되, 열 때는 "회의가 끝나고 각자 다르게 행동할 부분"을 묻는다.**

---

## 1. 합의점 찾기 개선

### 1-1. "제안"이 아니라 "수용"에서 투표 열기

**지금**
- `prompts/moderator/detect_decision.md`가 결정을 "*a proposal to conclude* or a confirmation"으로 정의해요.
- 그래서 한 사람의 "let's make …" 한 문장만으로 투표가 열려요 (UT3).

**바꿀 내용**
- 결정 = **쟁점 + 제안 + 다른 사람의 수용**, 세 가지가 모두 있어야 해요.
- 제안만 있으면 **후보**로만 기억하고, 투표는 열지 않아요.

| 파일 | 바꿀 내용 |
|---|---|
| `prompts/moderator/detect_decision.md` | 정의를 바꿔요: "A decision needs a proposal **and** a sign that at least one *other* member takes it up ("ok let's do that", "좋아 그걸로 가자"), or an explicit closing by the group." 한 사람의 제안만 있으면 `is_decision: false, candidate: true`. 출력에 `proposal_quote`와 `acceptance_quote`를 추가해요. |
| `agents/moderator.ts` `detectDecision()` | 두 인용문이 **실제 채팅에 있는지** 코드로 확인해요. 지금 `invitation_quote`를 확인하는 방식과 같아요 (76~77줄). 또 **제안한 사람과 수용한 사람이 다른지** 확인해요. 하나라도 안 맞으면 `is_decision = false`로 둬요. 예외는 `host_request`예요. 사람이 직접 요청한 거라 그대로 열어요. |
| `agents/protocol.ts` `DecisionDetection` | `candidate`, `proposal_quote`, `acceptance_quote` 필드를 추가해요. |

**근거**
- Fernández et al. (2008), *Modelling and Detecting Decisions in Multi-party Dialogue* (SIGdial)
  - 회의 속 결정을 **쟁점(issue) / 해결안(resolution: 제안·재진술) / 동의(agreement)**라는 여러 발화의 역할 묶음으로 봐요.
  - 이 역할 구조를 모델링하면 결정 탐지가 나아진다고 보고해요.
  - 지금 코드는 "제안" 한 발화만 보고 있어요.
- Purver et al. (2007), *Detecting and Summarizing Action Items in Multi-Party Dialogue*
  - 할 일(action item)도 **제기되고 → 논의되고 → 수락되는** 구간으로 찾아요.
- ⚠️ 위 두 논문은 초록과 서지만 확인했어요. 세부 분류(역할 이름 등)는 PDF에서 한 번 더 확인해 주세요.

### 1-2. 타이밍 규칙 (코드로 강제)

**지금**
- 메시지마다 판단하고, 조건이 맞으면 바로 열려요.
- 투표가 끝나면 대기 중인 다음 투표가 **바로** 열려요 (`openNextCheck()`, `meeting.ts` 555줄). UT3에서 3번 직후 4번이 열린 원인이에요.

**`agents/rules.ts`에 추가할 숫자** (처음 값은 아래로 두고, 테스트로 조정해요)

```ts
/** 첫 투표 전에 필요한 사람 메시지 수, 그리고 서로 다른 작성자 수. 토론 전 첫 문장에서는 열지 않아요. */
minMessagesBeforeFirstCheck: 4,
minAuthorsBeforeFirstCheck: 2,
/** 후보가 수용된 뒤, 단체방이 이만큼 조용해야 투표를 열어요 (대화가 끊기는 지점). */
checkQuietMs: 15_000,
/** 투표가 끝난 뒤(특히 의견이 갈린 뒤) 다음 자동 투표까지 최소 시간과 메시지 수. */
checkCooldownMs: 60_000,
checkCooldownMessages: 3,
/** 10분 안에 자동으로 열 수 있는 투표 수. 사람이 직접 요청한 건 세지 않아요. */
maxAutoChecksPer10Min: 2,
```

**`agents/meeting.ts`에서 바꿀 흐름**

```
지금:   메시지 → detectDecision → (결정이면) 바로 openCheck

바꾼 뒤: 메시지 → detectDecision
                    ├ candidate(제안만 있음) → pendingDecision에 저장하고 끝
                    └ 수용됨 → pendingDecision = 이 결정, readyAt = 지금 + checkQuietMs
        tick() 1초마다:
            pendingDecision이 있고
            + 마지막 메시지 후 checkQuietMs가 지났고
            + 쿨다운이 끝났고
            + 첫 투표 조건과 10분 상한을 통과했으면
            → reviewBeforeOpening → openCheck
        중간에 새 메시지가 오면 → 같은 결정에 대해 다시 판단해요 (변경, 철회, 수정 반영)
```

- 새 상태: `pendingDecision: { d, readyAt } | null`, `lastCheckClosedAt`, `lastCheckClosedMsgCount`
- `openNextCheck()`도 바로 열지 말고, 대기열 항목을 `pendingDecision`으로 옮겨서 **같은 타이밍 규칙**을 따르게 해요.
- 지금 `tick()`이 침묵 60초를 다루는 방식(`meeting.ts` 315~326줄)과 같은 구조라서 구현이 단순해요.

**근거**
- Adamczyk & Bailey (2004), *If not now, when?* (CHI)
  - 같은 알림이라도 **작업이 끊기는 지점(breakpoint)**에 띄우면, 가장 나쁜 시점보다 짜증, 시간 압박, 정신적 부담이 줄었어요.
  - "아직 대화 중인데 다음 투표가 열렸다"(UT3)는 전형적인 나쁜 시점이에요.
- Amershi et al. (2019), *Guidelines for Human-AI Interaction* (CHI): G3 "맥락에 맞춰 타이밍 정하기"

### 1-3. 중요한 결정만 투표하기

**지금**
- 결정이 얼마나 중요한지 보지 않아요.
- UT1-1: "중요하지 않은 주제에 꽂혀서 반복된 투표를 만들었다"

**바꿀 내용**

| 파일 | 바꿀 내용 |
|---|---|
| `detect_decision.md` | `action_change: true/false` 출력을 추가해요. 질문은 "이 결정 때문에 **누군가 회의 후에 하는 일이 달라지나?**" 표현 다듬기, 분위기, 회의 진행 방식("일단 아이디어 더 내보자")은 `false`예요. |
| `meeting.ts` `runDetect` | `action_change === false`면 투표를 열지 않아요. 결정 기록에는 "메모"로만 남기고, 사람이 원하면 "확인하기" 버튼으로 열게 해요. |

**근거**
- Horvitz (1999), *Principles of Mixed-Initiative User Interfaces* (CHI)
  - AI가 나서는 건 **얻는 이득이 방해 비용보다 클 때만** 해야 한다는 원칙이에요.
- 증명 방법은 **6-1 오프라인 평가**에서 "중요도 라벨"을 함께 달아 확인해요.

### 1-4. 수정이 나와도 "투표를 확인하는 투표"를 만들지 않기

**지금**
- `revision_quote`가 나오면 바로 새 버전 투표가 열리고, 모더레이터가 다시 공지해요 (`meeting.ts` 522~530줄).

**바꿀 내용**
1. 진행 중인 투표에 **아직 절반 미만이 답했으면** → 같은 투표 카드의 문장만 바꿔요.
   - 공지는 짧은 한 줄로만: "문장이 바뀌었어요: …"
   - 이미 답한 사람에게만 다시 답해달라고 표시해요.
2. 절반 이상이 답했으면 → 지금처럼 투표를 멈추고(`holdCheck`), 새 문장은 **1-2의 타이밍 규칙**을 거쳐서 열어요.

### 1-5. 사용자가 끌 수 있게

**피드백**
- UT1-1: "내가 요청할 때만 만들어줬으면"
- UT1-2: "원할 때만 꺼내 쓰고 싶다"
- 반대로 TA: "더 적극적이었으면"

→ **기본은 자동(규칙은 더 엄격하게)**으로 두고, 호스트가 바꿀 수 있게 해요.

| 파일 | 바꿀 내용 |
|---|---|
| `agents/meeting.ts`, `MeetingOptions` | `autoCheck: "auto" \| "suggest" \| "manual"` 옵션을 추가해요. `suggest`는 투표를 바로 열지 않고 "이거 확인할까요? [확인] [괜찮아요]" 칩만 보여줘요. |
| 투표 카드 UI (`src/PrivateWindow.tsx`) | **[건너뛰기]** 버튼을 추가해요. 건너뛰면 "답 안 함"으로 처리하고, 3분 타임아웃 규칙을 그대로 써요. |

**근거**: Amershi et al. (2019) G8 "쉽게 무시할 수 있게", G17 "전체를 끄고 켜는 설정 제공"

### 1-6. 그냥 질문을 "아이디어 요청"으로 착각하지 않기

**지금**
- 프롬프트에 "A factual question … leave this field empty"라는 문장은 있어요.
- 그런데 UT3에서 "What do we need to know about rooms?"가 아이디어 요청으로 처리됐어요.

**바꿀 내용**
- `detect_decision.md` 예시에 아래 문장을 추가해요.
  - "What do we need to know about rooms?" → `""` (정보를 묻는 질문)
  - "방에 대해 뭘 알아야 하지?" → `""`
- `tests/fixtures/moderator/detect_decision.json`에 이 두 문장을 **실패하면 안 되는 테스트**로 추가해요.
- 더 확실하게 하려면 `invitation_quote`를 별도의 작은 호출로 분리해서, 질문 종류(사실 / 의견 / 아이디어 요청)를 먼저 분류하게 해요.

---

## 2. 투표 만들기 개선

### 2-0. 최종안 (팀 논의 후 정리, 2-1~2-2보다 우선)

2-1의 "칸 채우기"(칸 5개 × 상태 4가지 × 결정 종류)는 너무 복잡해서 아래 단순한 안으로 바꿨어요.

**규칙 세 줄**
1. **채팅에 나온 말만 물어요.** 아무도 말하지 않은 것(아이디어 회의의 "누가/언제" 등)은 묻지 않아요.
2. **두 사람이 같은 부분을 다르게 말했으면 그걸 먼저 물어요.**
3. **그런 말이 없으면 투표를 열지 않고, 결정을 "투표 없이 기록"으로 남겨요.**

판단 기준: **"답이 갈리면 회의 후 행동이 달라지나?"**

**묻는 것과 묻지 않는 것의 경계 (팀 결정)**
- **묻는다**: 채팅에 나온 말이 **무엇을 가리키는지** 두 가지로 읽힐 때. 한 사람만 말했어도 물어요. 사용자가 그냥 넘어갈 수 있는 부분을 짚어주는 것이 모더레이터의 역할이에요.
  - 예: "포토부스로 하자" → "ㅇㅇ 좋아" → "'포토부스'는 어떤 형태인가요? / 업체 기계 대여 / 직접 꾸민 포토존 / 아직 모르겠어요"
  - 예: "모두가 제시어 10개" → "'모두'는 누구를 말하나요? / 기획하는 우리 3명 / 게임 참가자 전원"
- **묻지 않는다**: 아무도 말하지 않은 **실행 방법이나 세부**(누가, 언제, 어떻게 운영할지). 예: 아무도 사진 전달 방식을 말하지 않았는데 "폴라로이드 / QR"을 묻는 것.
- **보기**: 두 사람이 다르게 말했으면 그 말 그대로, 아니면 그 단어가 가리킬 수 있는 두 대상.
- **말하지 않은 "누가/언제"를 물을지**는 아직 정하지 않았어요. 일단 묻지 않고, 사용자 테스트(회의 후 각자 쓴 "할 일"의 차이가 빈칸 때문인지)로 정해요.

| | 지금 | 바뀐 뒤 |
|---|---|---|
| 보기 | 해석 2~3개 + 모르겠어요 (최대 4개) | 해석 2개 + 모르겠어요 (채팅에 해석이 3개 나왔을 때만 3개) |
| 근거 | 없음 | 애매한 말의 인용문(`ambiguity_quote`). 코드가 채팅에 있는지 확인 |
| 왜 묻는지 | 없음 | 카드와 공지에 한 줄 (`why`) |
| 애매한 게 없을 때 | 형식적인 투표 ("이렇게 이해하셨나요?") | **투표 없이 기록** (C안) |
| 언어 | 에이전트 테이블 절충안은 영어 고정 문장 ("Does this compromise work for you?", `meeting.ts` 903줄) | 절충안도 같은 규칙으로 질문을 만들고, 채팅 언어를 따라요 |

**C안: 투표 없이 기록**
- 단체방에 한 줄: "📝 기록했어요: …"
- Decision log에 "투표 없이 기록" 표시와 함께 남겨요. 숫자(n/n)는 붙이지 않아요.
- 모더레이터는 이 기록을 "이미 합의됨"으로 써요 (같은 결정에 투표를 다시 열지 않아요).
- 새 버튼은 없어요. 이의가 있으면 채팅에 말하거나("다시 논의할까요?" 흐름) log에서 고쳐요.
- 처음에는 "애매한 게 없다"는 판단을 보수적으로 해요.

**바꿀 파일**: 새 프롬프트 `prompts/moderator/frame_check.md` (질문·보기 전용, 결정이 나왔을 때만 호출). `detect_decision.md`는 그대로 둬요. 같은 프롬프트에서 질문 규칙을 고치자 결정 판정이 흔들렸어요(아래 "구현 중 확인한 것"). `agents/moderator.ts` (인용 확인, 보기 수), `agents/critic.ts`·`critic_check.md` (형식 질문 규칙), `agents/protocol.ts` (`DecisionRecord.checkId` 선택값, 기록 방식 표시), `agents/meeting.ts` (투표 대신 기록, 절충안 질문), `src/PrivateWindow.tsx`·`src/Group.tsx` (왜 묻는지 한 줄, "투표 없이 기록" 표시).

**구현 중 확인한 것**: 처음에는 `detect_decision.md` 안의 질문 규칙만 바꿨어요. 그런데 질문 규칙을 바꾸면(JSON 칸 두 개만 추가해도) 결정 판정이 흔들렸어요. 결정인데 "결정 아님"으로 판정한 경우가 원래 3건이었는데, 질문 규칙을 고친 버전들에서는 5건, 9건, 15건, 18건으로 늘었어요 (168회 중). 그래서 질문·보기를 `frame_check.md`라는 별도 호출로 분리했어요. 결정 판정 프롬프트는 원본 그대로예요. 대신 결정이 나왔을 때만 모델 호출이 한 번 늘어요.

**포기하는 것**: 말하지 않은 빈칸(예: "신청서 내자" → "콜", 누가 낼지 미정)은 잡지 않아요. 데이터에서 문제가 되면 그때 추가해요.

**UT1 실제 투표 6개로 본 지금 상태** (`data/dec-meeting-jw-jieun-gayeon.json` agreementChecks)
| 버전 | 결정 | 질문 | 문제 |
|---|---|---|---|
| 1 | 언덕과 A/B관 문제를 더 논의한다 | A/B관의 어떤 문제를 더 논의할까요? (보기 4개) | 회의 진행 결정 (1-3), 보기 많음 |
| 2 | B관 먼저, 이어서 A관 논의 | Does this compromise work for you? | 회의 진행 결정, **한국어 회의에 영어**, 형식 질문 |
| 3 | …언덕은 이후 논의 | 언덕 오르기의 불편함은 언제 논의하나요? | 회의 진행 결정, "아직 정하지 않음"과 "아직 잘 모르겠어요"가 겹침 |
| 4 | …언덕은 필요하면 논의 | 언덕은 어떤 경우에 추가로 논의하나요? | 회의 진행 결정, 문구 수정마다 새 투표 |
| 5 | 언덕은 필요하면 논의 | Does this compromise work for you? | 영어, 형식 질문 |
| 6 | 엘리베이터 앞에 아이패드 설치, 줄 선 사람이 누름 | 줄 서 있는 사람들은 언제 누르나요? | 실제 행동에 관한 질문 (이후 채팅에서 "줄에 설 때 한 번"으로 정리됨) |

→ 6개 중 5개가 회의 진행 결정, 2개가 영어 형식 질문이었어요. 행동에 관한 질문은 1개뿐이었어요.

### 2-1. "애매한 부분"을 칸 채우기로 찾기 (가장 중요)

**지금**
- 우선순위가 ① 채팅에서 **다르게 말한** 단어 → ② 모호한 단어 → ③ 무엇을 할지예요.
- UT2의 "**모두가** 제시어 10개 준비"는 채팅에서 아무도 다르게 말하지 않았어요. 그래서 ①에 걸리지 않았어요.
- 겉으로는 누가·몇 개·무엇이 다 있어 보여서, 형식적인 질문으로 끝났을 가능성이 커요.

**바꿀 내용**: AI가 질문을 만들기 전에 **실행 칸**을 먼저 채우게 해요.

| 칸 | 묻는 것 | UT2 예 |
|---|---|---|
| **누가** (실행하는 사람) | 이 일을 실제로 하는 사람은? | "모두" → 기획 3명? 참가자 12명? ❗ |
| **누구에게 / 대상** | 누구를 위한 건가? | 참가자 |
| **무엇을** (결과물) | 구체적으로 뭘 만들거나 하나? | 제시어 |
| **얼마나** | 양이나 범위는? | 10개 (1인당? 전체?) ❗ |
| **언제** | 언제까지? | 행사 전 |

각 칸을 이렇게 표시하게 해요.
- `explicit`: 채팅에 분명히 있음
- `vague`: 말은 했지만 두 가지로 읽힘
- `missing`: 아무도 말하지 않음

**질문을 고르는 순서 (새 순서)**
1. **누가**가 `vague` 또는 `missing`인 경우. 특히 "모두 / 다들 / 각자 / 우리 / everyone / we / all / each" 같은 집단 주어가 있을 때
2. 채팅에서 사람마다 다르게 말한 칸 (지금의 1순위)
3. **얼마나 / 무엇을**이 `vague`인 경우
4. 나머지

**최종 기준 (프롬프트에 넣을 한 줄)**
> "If members picked different answers to this question, would they **do different things after the meeting**? Ask the question where the answer is yes."

| 파일 | 바꿀 내용 |
|---|---|
| `detect_decision.md` | ambiguity 섹션을 위 칸 채우기와 새 순서로 바꿔요. 출력에 `slots: { who, for_whom, what, how_much, when }`를 추가해요. 값은 `"explicit" \| "vague" \| "missing"`이고, 디버깅과 평가에 쓰여요. |
| `agents/critic.ts` `checkRisks()` | 결정 문장에 집단 주어가 있는데 `ambiguity`가 담당자나 대상이 아니면 위험으로 추가해요: "collective subject but the question is not about who". |
| `agents/moderator.ts` | `slots`를 받아 그대로 `DecisionDetection`에 넘겨요 (로그용). |

집단 주어를 찾는 정규식 예:
```ts
const COLLECTIVE = /\b(everyone|everybody|we|all of us|each|every one|people|they)\b|모두|다들|각자|우리|전원|다 같이/i;
```

**근거**
- Purver et al. (2007): 회의의 할 일을 **설명 / 담당자 / 기한 / 수락**으로 나눠 다뤄요. 담당자는 결정 정보의 핵심 칸이에요. (⚠️ 세부 분류는 PDF로 확인 필요)
- Stasser & Titus (1985) "숨겨진 프로필(hidden profile)": 집단은 **모두가 이미 공유한 정보**만 주로 이야기하고, 각자만 가진 정보는 묻혀요. "채팅에 드러난 차이만 묻는" 지금 로직이 딱 이 함정에 빠져요.
- Clark & Brennan (1991), *Grounding in Communication*: "같은 말에 동의함"과 "같은 뜻으로 이해함"은 달라요. 서로 이해했다는 증거는 **지금 목적에 충분할 만큼** 쌓아야 해요. 그 목적은 회의 후의 행동이에요.
- **우리 데이터**: UT2에서 3/3 찬성 → 회의 후 안내문 3가지가 모두 달랐어요.

### 2-2. 형식적인 질문은 거의 쓰지 않기

**지금**
- 내용이 다 구체적이면 "Yes, as stated / I understood it differently"를 써요.
- UT2 보고서: "이미 모두 받아들인 문장에 또 투표하는 것"보다 "누가 하나요?" 한 번이 나았을 것

**바꿀 내용**
- 형식적인 질문은 **모든 칸이 `explicit`일 때만** 허용해요.
- 그때도 투표 대신 "이렇게 기록할게요: … [이의 있음]" **한 줄 확인**으로 바꿔요. 아무도 누르지 않으면 30초 뒤 합의로 기록해요.
- `critic.ts` `checkProblems()`: 형식적인 보기가 있는데 칸 중 하나라도 `vague`/`missing`이면 **문제**로 처리해요 (지금은 "위험"이에요).

### 2-3. 보기 수 줄이기

**지금**: 실제 보기 2~3개 + "아직 모르겠어요" → 최대 4개 (`moderator.ts` 78줄 `slice(0, 4)`)
**피드백**: UT1-3 "보기가 너무 많다"

**바꿀 내용**
- 기본은 **2개 + "아직 모르겠어요"**예요.
- 3번째 보기는 채팅에 실제로 세 가지 해석이 나왔을 때만 써요.
- `moderator.ts`: 실제 보기를 `slice(0, 3)`으로 줄이고, 프롬프트에서 "2 readings by default"로 바꿔요.

### 2-4. 왜 이 질문을 하는지 한 줄로 보여주기

**피드백**: TA "확인이 필요한 걸 잡아내는지 의문이었다"
**이유**: 잡아내더라도 **왜** 묻는지 보이지 않아요.

**바꿀 내용**
- `openCheck` 공지에 `ambiguity`를 넣어요.
  - 예: "'모두'가 누구인지 사람마다 다르게 이해할 수 있어서 확인해요."
- 투표 카드에도 같은 문장을 작게 넣어요.

**근거**: Amershi et al. (2019) G11 "AI가 왜 그렇게 했는지 알 수 있게"

### 2-5. 결과와 찬성 기준을 분명하게

**지금 코드 상태 (확인 필요)**
- UI는 이미 `approve: !isUnsure(label)`로 보내요 (`src/PrivateWindow.tsx` 421줄). 그래서 **지금 코드에서는 "아직 모르겠어요"가 찬성으로 세지지 않아요.**
- UT1-3의 "모르겠어요를 눌렀는데 동의로 나왔다"는 둘 중 하나예요.
  - (a) 테스트 당시 버전이 달랐다
  - (b) 결과 문구를 잘못 읽게 만들었다
- → **UT1 회의 로그(서버 store의 meetings/trace)로 확인**해야 해요.

**어느 쪽이든 바꿀 내용**
- 결과 문구를 숫자 대신 문장으로 바꿔요.
  - 예: "3명 중 2명이 같은 뜻으로 이해하고 동의했어요. 1명은 아직 정하지 못했어요."
- 투표 카드에 규칙을 한 줄로 적어요: "'아직 모르겠어요'는 동의로 세지 않아요."
- 보기별 득표수(UT1-2 요청)는 **익명성과 맞바꾸는 문제**예요. 그래서 바로 넣지 말고 6-3의 사용자 테스트로 정해요.

---

## 3. 투표 개수 줄이기와 "답 안 하는 사람" 처리 (추가)

### 3-0. 문제: 투표가 쌓이는 구조

지금 코드에서 투표가 쌓이는 과정은 이래요.

```
① 한 명이 투표를 끝까지 안 함
   → meeting.ts tick(): 3분이 지나도 "답이 2개 이상"이어야만 비교해요 (314줄)
   → 3명 중 1명만 답했으면 투표가 영원히 열려 있음
② 투표가 열려 있는 동안 새 결정이 나옴
   → 절반 이상 답했으면 queueCheck()로 대기열에 쌓임 (548줄)
   → 대기열 개수 제한 없음 + 쌓일 때마다 "Noted: … 나중에 확인할게요" 공지가 단체방에 올라감
③ 2명이 답해서 비교하더라도
   → "모두 찬성"(approved === total)이 아니면 실패로 처리 (703줄)
   → 답 안 한 사람이 "반대"처럼 세져서 "Agreement 2/3" + 에이전트 테이블이 열림
   → 같은 결정에 투표가 또 생김
④ 투표가 끝나면 대기열의 다음 투표가 바로 열림 (openNextCheck)
⑤ 닫힌 투표 카드도 개인 창에 "This version is closed"로 계속 남음 (PrivateWindow.tsx 439줄)
```

→ **답 안 하는 사람 한 명이 "투표가 안 닫힘 → 대기열 쌓임 → 실패 처리 → 재투표"의 연쇄를 만들어요.** 화면에는 열린 카드와 닫힌 카드, 대기 공지가 계속 쌓여요.

관련 피드백
- UT1-1: "투표가 너무 잦았다"
- UT1-3: "동시에 투표가 올라와서 두 주제를 논의해야 했다"
- UT3: "3번 직후 4번이 바로 열렸다"
- 실제 관찰: 끝까지 투표 안 하는 사람이 있었고, 그 투표가 열린 채로 UI를 가렸어요

### 3-1. 투표 개수 상한: "한 번에 1개, 대기 1개, 시간당 상한"

| 규칙 | 지금 | 바꿀 값 |
|---|---|---|
| 동시에 열리는 투표 | 1개 | 1개 (그대로) |
| **대기열** | 제한 없음, 쌓일 때마다 단체방 공지 | **최대 1개.** 새 결정이 오면 기존 대기 항목을 **교체**해요. 팀은 이미 다음 이야기로 넘어갔으니까요. 공지는 하지 않고 작은 "다음 확인 대기 중" 표시만 보여줘요. |
| 오래된 대기 항목 | 계속 남음 | 대기 후 단체방 메시지가 **8개 넘게** 지나면 버려요 (낡은 결정) |
| 자동 투표 빈도 | 제한 없음 | **10분에 2개** (1-2의 `maxAutoChecksPer10Min`)와 **회의당 기본 5개** 예산. 예산을 다 쓰면 1-5의 "제안만" 모드로 바뀌어요. 사람이 직접 연 투표는 세지 않아요. |
| 가벼운 결정 | 전부 정식 투표 | 칸이 모두 분명하면 정식 투표 대신 **"이렇게 기록할게요 [이의 있음]" 한 줄**만 보여줘요 (2-2). 투표로 세지 않아요. |

`agents/rules.ts`에 추가할 값:

```ts
/** 열려 있는 투표 뒤에 기다릴 수 있는 결정 수. 새 결정은 기존 대기 항목을 교체해요. */
maxQueuedChecks: 1,
/** 대기 중에 단체방 메시지가 이만큼 지나면 그 결정은 버려요. */
queueStaleMessages: 8,
/** 회의 하나에서 자동으로 여는 정식 투표 수. 다 쓰면 "제안만" 모드가 돼요. */
autoCheckBudget: 5,
```

`agents/meeting.ts`에서 바꿀 곳:
- `queueCheck()` (548줄): `push` 대신 `this.nextChecks = [항목]`으로 바꾸고, 큐에 넣은 시점의 메시지 수를 함께 저장해요. `moderatorSays("Noted: …")`는 지워요.
- `openNextCheck()` (555줄): 오래된 항목은 버리고, 1-2의 타이밍 규칙을 거쳐서 열어요.

**근거**
- **설문 피로 (survey fatigue)**: Porter, Whitcomb & Weitzer (2004)
  - 같은 대상에게 설문을 여러 번 보내면 **뒤로 갈수록 응답률이 크게 떨어져요.**
  - 피로는 개수뿐 아니라 **내 일과 얼마나 관련 있다고 느끼느냐**에도 달려 있어요.
  - → 투표 수를 줄이고(상한), 남은 투표는 중요한 것만(1-3, 2-1) 열어야 해요.
- **대기열을 교체하는 이유**: Adamczyk & Bailey (2004)
  - 끼어드는 시점이 나쁘면 짜증이 커져요.
  - 팀이 이미 다른 주제로 넘어간 뒤에 예전 결정 투표를 여는 건 나쁜 시점이에요.
- **우리 데이터로 바로 확인하기**: 6-5에서 기존 UT 로그로 **"몇 번째 투표인지에 따라 응답률과 응답 시간이 어떻게 변하는지"**를 볼 수 있어요. 뒤로 갈수록 떨어지면, 상한 값을 정하는 직접 근거가 돼요.

### 3-2. 답 안 하는 사람: 마감 시간과 정족수

**원칙**: 답하지 않음 ≠ 반대, 답하지 않음 ≠ 동의

- "침묵 = 동의"로 처리하면 안 돼요. CrossCheck의 출발점이 **"말 안 하는 사람이 사실은 다르게 이해하고 있었다"**는 문제니까요 (설문: 8명이 흐름을 끊기 싫어서 묻지 않음).
- 그렇다고 "침묵 = 반대"로 처리하면 지금처럼 투표가 실패하고 쌓여요.
- → **"응답 없음"을 따로 세요.**

**새 흐름**

```
투표 열림 → 마감 시간(answerDeadlineMs, 기본 2분)
  ├ 모두 답함 → 지금처럼 바로 비교
  └ 마감됨
      ├ 답한 사람 ≥ 정족수(과반, 3명이면 2명)
      │    → 답한 사람끼리만 비교
      │    → 모두 같은 뜻 + 모두 찬성이면 기록: "합의 2/2 (1명 응답 없음)"
      │    → 결정 기록에 unanswered: 1 표시
      │    → 응답 안 한 사람의 개인 창에 접힌 카드 1개:
      │       "놓친 확인: '…'로 기록됐어요. [이대로 좋아요] [다시 논의하고 싶어요]"
      │       → "다시 논의"를 누르면 이미 있는 askToRevisit() 흐름을 그대로 재사용해요
      └ 답한 사람 < 정족수
           → 투표를 "만료"로 닫아요 (새 상태 expired)
           → 짧게 공지: "답이 모이지 않아 확인을 닫았어요. 필요하면 다시 열 수 있어요."
           → 결정은 "확인 안 됨"으로 남기고, 에이전트 테이블은 열지 않아요
```

`agents/rules.ts`:
```ts
/** 이 시간이 지나면 답한 사람만으로 판단해요 (checkTimeoutMs 대신). */
answerDeadlineMs: 120_000,
/** 마감 때 비교하려면 필요한 응답 비율. 3명이면 2명. */
quorumShare: 0.5, // 응답 수 > 인원 × quorumShare
```

| 파일 | 바꿀 내용 |
|---|---|
| `agents/protocol.ts` | `Check.status`에 `"expired"` 추가. `DecisionRecord`에 `unanswered?: number`, `Check`에 `responders?: string[]` 추가 |
| `agents/meeting.ts` `tick()` (314줄) | "3분 + 답 2개 이상" 조건을 "마감 + 정족수" 규칙으로 바꾸고, 정족수 미달이면 `expireCheck()` |
| `agents/meeting.ts` `runCompare()` (703줄) | `total`을 `askedOf.length` 대신 **답한 사람 수**로 계산하고, 응답 없음 수는 따로 기록해요. 공지 문구: "합의 2/2 (1명 응답 없음)" |
| 새 함수 `expireCheck()` | 카드를 닫고, 짧게 공지하고, `openNextCheck()` |
| 새 카드 종류 `missed_check` | 응답 안 한 사람에게만 보여주는 접힌 카드. "다시 논의"는 `askToRevisit()`으로 연결해요 |

**근거**
- **회의 규칙의 "정족수(quorum)"**: 전원이 아니라 정해진 수가 모이면 결정을 유효하게 보는 오래된 방식이에요.
- **Apache 재단의 "lazy consensus"**
  - 제안을 올리고 **정해진 기간(보통 72시간) 동안 이의가 없으면** 진행해요.
  - 대신 이의를 제기할 기회는 항상 열려 있어요.
  - 우리 안은 침묵을 동의로 세지는 않고, **응답 안 한 사람에게 이의 제기 통로(놓친 확인 카드)를 남기는 점**만 가져와요.
  - Apache 문서도 "lazy consensus가 항상 적절하지는 않다"고 적고 있어요. 그래서 동의로 세는 부분까지 그대로 가져오진 않아요.
- **실제 관찰**: 투표를 끝까지 안 하는 사람이 있었어요. 지금 코드에서는 그 경우 투표가 영원히 열려 있거나(답 1개 이하), 실패로 처리돼요(답 2개 이상).

### 3-3. 쌓인 카드 정리: 열린 것 하나만 크게

**지금**
- 단체방: 투표마다 "Agreement check …", "Noted …" 공지가 계속 새로 올라가요.
- 개인 창: 닫힌 카드도 "This version is closed"로 계속 남아요.

**바꿀 내용**

| 위치 | 바꿀 내용 |
|---|---|
| 개인 창 (`src/PrivateWindow.tsx`) | 닫힌 투표 카드는 **한 줄로 접어요** ("✓ 확인 끝: … / 내 답: …"). 펼치기는 가능해요. 화면에 크게 보이는 건 **지금 열린 투표 하나**뿐이에요. |
| 단체방 (`src/Room.tsx`) | 같은 결정의 새 버전이나 대기 상태는 **새 메시지 대신 기존 투표 말풍선을 갱신**해요 (버전 번호, 진행 상태). |
| 응답 상태 표시 | "2/3명 답함 · 1분 남음"처럼 **마감까지 남은 시간**을 보여줘요. 이름은 보여주지 않아요. |
| 건너뛰기 (1-5) | [건너뛰기]를 누르면 바로 "응답 없음"으로 처리하고, 카드를 접어요 |

**근거**
- Masicampo & Baumeister (2011), *Consider it done!*
  - 끝나지 않은 일은 다른 일을 하는 중에도 **머릿속에 계속 떠올라** 수행을 방해해요.
  - 구체적인 계획을 세우면 그 방해가 사라졌어요.
  - → 열린 카드, 닫혔지만 그대로 펼쳐진 카드는 "끝나지 않은 일"처럼 보여요. **확실히 닫고 접는 것**이 회의 대화에 집중하는 데 도움이 될 거예요.
- Iqbal & Horvitz (2010), 알림 현장 연구
  - 사람들은 알림을 **방해**로 느끼면서도, **상황을 알려주는 장치**로는 원했어요.
  - → 큰 공지 대신 **작은 상태 표시**("다음 확인 대기 중", "2/3명 답함")로 바꾸는 근거예요.
- Amershi et al. (2019) G8 "쉽게 무시하고 넘길 수 있게"

### 3-4. 기대 효과 (UT3 흐름에 적용해 보기)

| | 지금 | 바꾼 뒤 |
|---|---|---|
| 한 명이 답을 안 함 | 투표가 계속 열리고 대기열이 쌓임 | 2분 뒤 답한 사람끼리 판단하고, 그 사람에게는 놓친 확인 카드 |
| 투표 중에 새 결정 3개 | 대기 3개 + 공지 3개 | 대기 1개 (가장 최근 것), 공지 0개 |
| 3번 확인 직후 4번 | 바로 열림 | 쿨다운 60초 + 대화가 끊길 때 열림 |
| 개인 창 | 닫힌 카드 4~5개가 펼쳐져 있음 | 열린 카드 1개 + 접힌 기록 줄 |


## 4. 파일별 변경 요약

| 파일 | 변경 내용 | 섹션 |
|---|---|---|
| `prompts/moderator/detect_decision.md` | 결정 = 제안 + 수용, 후보 개념, `action_change`, 칸 채우기와 새 우선순위, 형식적 질문 제한, 보기 2개 기본, 정보 질문 예시 | 1-1, 1-3, 1-6, 2-1~2-3 |
| `agents/moderator.ts` | 수용 인용문 확인, 제안자 ≠ 수용자 확인, `slots` 전달, 보기 수 제한 | 1-1, 2-1, 2-3 |
| `agents/protocol.ts` | `DecisionDetection`에 `candidate`, `proposal_quote`, `acceptance_quote`, `action_change`, `slots` 추가. `Check.status`에 `expired`, `DecisionRecord.unanswered`, 카드 종류 `missed_check` 추가 | 1-1, 2-1, 3-2 |
| `agents/rules.ts` | `minMessagesBeforeFirstCheck`, `minAuthorsBeforeFirstCheck`, `checkQuietMs`, `checkCooldownMs`, `checkCooldownMessages`, `maxAutoChecksPer10Min`, `maxQueuedChecks`, `queueStaleMessages`, `autoCheckBudget`, `answerDeadlineMs`, `quorumShare` | 1-2, 3-1, 3-2 |
| `agents/meeting.ts` | `pendingDecision`과 tick에서 열기, 쿨다운, `openNextCheck` 타이밍, 수정 시 카드 교체, `autoCheck` 모드, 공지에 이유 넣기, 결과 문구, 대기열 1개로 교체, 마감과 정족수(`tick`, `runCompare`), `expireCheck()`, 놓친 확인 카드 | 1-2~1-5, 2-4, 2-5, 3-1, 3-2 |
| `agents/critic.ts` | 집단 주어 위험 감지, 칸이 비어 있는데 형식적 질문이면 문제로 처리 | 2-1, 2-2 |
| `src/PrivateWindow.tsx` | 건너뛰기 버튼, 이유 한 줄, 찬성 규칙 안내, 닫힌 카드 한 줄로 접기, 놓친 확인 카드, 남은 시간 표시 | 1-5, 2-4, 2-5, 3-3 |
| `src/Room.tsx` | 투표 말풍선을 새로 올리지 않고 갱신, "다음 확인 대기 중" 작은 표시 | 3-1, 3-3 |
| `tests/fixtures/moderator/detect_decision.json` | UT2 "모두" 사례, UT3 정보 질문, "제안만 있음 → 열지 않음" 사례 추가 | 6-1 |
| `package.json` | `"eval:commitment": "tsx tests/eval_commitment.ts"` 추가. 파일 주석에는 있는데 스크립트가 없어요. | 6-1 |

---

## 5. 우선순위

| 순서 | 할 일 | 이유 |
|---|---|---|
| **P0** | 1-1 수용 기준, 1-2 타이밍 규칙, 2-1 칸 채우기와 "누가" 우선, **3-1 대기열 1개, 3-2 마감과 정족수**, 테스트 케이스 추가 | 부정 피드백의 대부분(빈도, 쌓임)과 TA 감점(정확도)을 동시에 다뤄요. 3-1과 3-2는 코드만 고치면 돼서 가장 빨리 효과를 볼 수 있어요 |
| **P1** | 1-4 수정 처리, 2-2 형식적 질문 제한, 2-4 이유 표시, 1-6 정보 질문 | "투표를 확인하는 투표", "왜 묻는지 모르겠다" |
| **P1** | 3-3 닫힌 카드 접기, 말풍선 갱신 | UI가 막히는 문제 |
| **P2** | 1-3 중요도, 1-5 모드와 건너뛰기, 2-3 보기 수, 2-5 결과 문구, 3-1 회의당 예산 값 조정 | UI 작업이 같이 필요하거나 테스트로 정할 부분 |

---

## 6. 근거를 직접 만드는 방법 (테스트 계획)

논문은 **방향**만 알려줘요. 숫자(15초? 60초?)와 프롬프트 문장은 **우리 데이터로** 정해야 해요.

### 6-1. 오프라인 평가 A: "언제 열어야 하나" (비용 낮음, 먼저)

이미 있는 도구 `tests/eval_commitment.ts`를 써요. 메시지마다 "결정인가?"를 묻고, 사람이 단 라벨과 비교해요.

1. **데이터 모으기**: UT1, UT2, UT3의 실제 단체방 대화를 서버 저장소(Render의 store)에서 꺼내요.
   - 시나리오 폴더 형식으로 정리해요: `tests/scenarios/ut1/*.json` + `annotations.csv`
2. **라벨 달기**: 팀원 **2명 이상**이 메시지마다 라벨을 달아요.
   - "여기서 투표가 열려야 하나?" → `yes / no / borderline`
   - "중요도" → `action / minor`
3. **사람끼리 일치도 보기 (Cohen's kappa)**
   - 사람끼리도 일치하지 않는 메시지는 AI에게 기대하면 안 돼요. 그게 목표의 상한선이에요.
4. **지금 로직과 새 로직 비교**

| 지표 | 뜻 | 목표 (처음 값) |
|---|---|---|
| 정밀도 (precision) | AI가 연 투표 중 사람도 "열어야 한다"고 한 비율 | ≥ 0.8 (지금 "너무 자주"의 원인) |
| 재현율 (recall) | 사람이 "열어야 한다"고 한 곳 중 AI가 연 비율 | ≥ 0.7 |
| 오경보 / 메시지 20개 | 불필요한 투표 빈도 | ≤ 1 |

```bash
npm run eval:commitment -- tests/scenarios/ut1
```

### 6-2. 오프라인 평가 B: "무엇을 물어야 하나"

UT2에서 쓴 방법을 평가 기준으로 써요. **회의 후에 각자 쓴 안내문이 어디서 달라졌나 = 정답 칸**이에요.

1. UT2의 "모두가 제시어 10개" 결정을 테스트 케이스로 만들어요.
   - 정답: `ambiguity`가 담당자나 대상과 관련된 것
2. 팀원이 비슷한 사례를 10~20개 더 만들어요. 집단 주어, 숫자의 단위(1인당/전체), 대상이 애매한 경우를 섞어요.
3. 지표: **AI가 고른 애매함이 정답 칸과 같은 비율.** 지금 프롬프트와 새 프롬프트를 비교해요.

```bash
npm run test:moderator
```

### 6-3. 사용자 테스트 (A/B)

**설계**
- 같은 그룹이 주제 2개로 회의를 2번 해요.
- 한 번은 지금 로직, 한 번은 새 로직이고, 순서는 그룹마다 바꿔요.

**측정**

| 지표 | 방법 | 무엇을 보나 |
|---|---|---|
| **회의 후 행동 일치** | 회의 직후 "회의 끝나고 무엇을, 누가 할지 다른 사람에게 안내문을 써주세요" (UT2 방식) | 안내문이 서로 다른 칸의 수. **가장 중요한 결과 지표**예요. |
| 방해감 | "모더레이터가 대화를 방해했다" 7점 척도 | 너무 자주 끼어드는지 |
| 쓸모 | 투표마다 "이 확인은 필요했다" 예/아니오 (회의 후 목록으로 보여줌) | 정밀도의 사용자 버전 |
| 자동 투표 수 | 로그(trace)에서 `check_opened` 개수를 셈 | 빈도 |

**보기별 득표수 공개 여부 (2-5)**
- 같은 테스트에서 결과 화면을 두 가지로 보여주고 물어봐요.
  - A: "3명 중 2명"
  - B: 보기별 표 수
- 질문: "어느 쪽이 더 편한가", "소수 의견이었을 때 부담스러웠나"

### 6-4. 숫자 정하기 전에 Wizard-of-Oz

- `checkQuietMs`(15초? 30초?) 같은 숫자는 코드로 여러 버전을 만들기보다, **사람이 모더레이터 역할을 대신 하는 방식**으로 먼저 정해요.
- 사람이 직접 "지금 투표를 열면 좋겠다" 버튼을 누르는 실험 한 번으로 좋은 타이밍을 관찰해요.
- 진행자가 화면을 보면서 "지금이 적절한 순간인가"를 기록해요.
- 비용이 낮고, 1-2 숫자의 근거가 돼요.

---

### 6-5. 지금 있는 로그로 "투표 개수" 근거 만들기 (바로 가능)

UT1~3의 회의 기록(서버 store의 meetings와 trace)에서 투표마다 아래를 뽑아요.

| 값 | 어디서 |
|---|---|
| 투표 순번 (회의에서 몇 번째) | `check_opened` 이벤트 순서 |
| 응답률 (답한 사람 / 인원) | `check.answers` 수 / `askedOf` 수 |
| 첫 응답, 마지막 응답까지 걸린 시간 | `agent_to_mod` `check_reply` 이벤트 시각 − `createdAt` |
| 끝난 방식 | 전원 응답 / 3분 타임아웃 / 끝내 안 닫힘 / 다른 투표에 교체됨 |
| 열린 동안 대기열에 쌓인 수 | 그 사이 `check_queued` 공지 수 |

**보고 싶은 것**
1. **순번이 뒤로 갈수록 응답률이 떨어지고 응답이 느려지나?**
   - 그렇다면 Porter et al. (2004)의 설문 피로와 같은 현상이 우리 앱에서도 생긴다는 직접 근거가 돼요.
   - 떨어지기 시작하는 순번을 `autoCheckBudget` 값으로 정해요.
2. **응답 시간 분포의 90%가 몇 초 안에 들어오나?** → 그 값을 `answerDeadlineMs`로 정해요. 지금 3분은 근거 없이 정한 값이에요.
3. **"끝내 안 닫힘"이나 "교체됨"이 몇 %인가?** → 3-2가 실제로 얼마나 많은 경우를 고치는지 알려줘요.

UT1~3은 3그룹뿐이라 숫자는 **참고용**이에요. 6-3 A/B 테스트에서 같은 값을 다시 재서 확인해요.

## 참고 문헌

- Adamczyk, P. D., & Bailey, B. P. (2004). If not now, when? The effects of interruption at different moments within task execution. *CHI 2004*, 271–278. https://hci.rwth-aachen.de/materials/conferences/CHI2004/1p271.pdf
- Amershi, S. et al. (2019). Guidelines for Human-AI Interaction. *CHI 2019*. https://www.microsoft.com/en-us/research/publication/guidelines-for-human-ai-interaction/
- Clark, H. H., & Brennan, S. E. (1991). Grounding in communication. In *Perspectives on Socially Shared Cognition*. APA.
- Fernández, R., Frampton, M., Ehlen, P., Purver, M., & Peters, S. (2008). Modelling and Detecting Decisions in Multi-party Dialogue. *SIGdial 2008*. https://aclanthology.org/W08-0125/
- Iqbal, S. T., & Horvitz, E. (2010). Notifications and Awareness: A Field Study of Alert Usage and Preferences. *CSCW 2010*, 27–30. https://www.erichorvitz.com/shamsi_iqbal-eric_horvitz_cscw_2010.pdf
- Masicampo, E. J., & Baumeister, R. F. (2011). Consider it done! Plan making can eliminate the cognitive effects of unfulfilled goals. *Journal of Personality and Social Psychology*. https://pubmed.ncbi.nlm.nih.gov/21688924/
- Porter, S. R., Whitcomb, M. E., & Weitzer, W. H. (2004). Multiple surveys of students and survey fatigue. *New Directions for Institutional Research*, 121. https://www.purdue.edu/idata/documents/Porter-et-al-2004-survey-fatigue.pdf
- The Apache Software Foundation. Voting / Lazy consensus. https://apache.org/foundation/voting, https://training.apache.org/developers/decisions.html
- Horvitz, E. (1999). Principles of Mixed-Initiative User Interfaces. *CHI 1999*.
- Kim, S., Eun, J., Oh, C., Suh, B., & Lee, J. (2020). Bot in the Bunch: Facilitating Group Chat Discussion by Improving Efficiency and Participation with a Chatbot. *CHI 2020*. https://soominkim.github.io/project/CHI20_Kim_Bot_Bunch.pdf
- Kuhn, L., Gal, Y., & Farquhar, S. (2023). CLAM: Selective Clarification for Ambiguous Questions with Generative Language Models. https://arxiv.org/abs/2212.07769
- Purver, M. et al. (2007). Detecting and Summarizing Action Items in Multi-Party Dialogue. *SIGdial 2007*. https://aclanthology.org/2007.sigdial-1.4
- Stasser, G., & Titus, W. (1985). Pooling of unshared information in group decision making. *Journal of Personality and Social Psychology*, 48(6), 1467–1478.

> Clark & Brennan, Horvitz, Stasser & Titus는 이번에 검색으로 확인하지 않고 알고 있는 내용으로 적었어요. 보고서에 인용하기 전에 원문을 한 번 확인해 주세요.
> Kim et al. (2020)과 Kuhn et al. (2023)은 관련 연구 맥락용이에요. 그룹 채팅 진행 봇, "애매할 때만 되묻기"가 정확도를 높인다는 결과예요.
