import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import type {
  QuizAttemptOut,
  QuizSessionOut,
  QuizSingleAnswerResponse,
  QuizSubmitPayload,
  SharedQuizInfo,
} from '../../types';
import { testService } from '../../services/test.service';
import { questionService } from '../../services/question.service';
import { resultService } from '../../services/result.service';
import { resolveAssetUrl } from '../../config/env';
import './PublicQuiz.css';

interface StoredSession {
  attempt_id: string;
  session_token: string;
}

interface ActiveFeedback {
  isCorrect: boolean;
  isPartial: boolean;
  selectedKeys: string[];
  correctKeys: string[];
  pointsEarned: number;
  streak: number;
  pauseMs: number;
}

const HEARTBEAT_INTERVAL_MS = 25_000;
const MAX_HIDDEN_HEARTBEAT_MS = 2 * 60 * 1000;

function formatTimer(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatDuration(sec: number | null | undefined): string {
  if (sec === null || sec === undefined) return '—';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m === 0) return `${s} сек`;
  return `${m} мин ${s} сек`;
}

const PublicQuiz: React.FC = () => {
  const { shareCode } = useParams<{ shareCode: string }>();
  const storageKey = `equiz_guest_session_${shareCode}`;

  const [step, setStep] = useState<'loading' | 'intro' | 'testing' | 'result' | 'error'>('loading');
  const [errorText, setErrorText] = useState<string>('');
  const [quizInfo, setQuizInfo] = useState<SharedQuizInfo | null>(null);

  // Старт экраны
  const [participantName, setParticipantName] = useState<string>('');
  const [starting, setStarting] = useState<boolean>(false);

  // Белсенді сессия
  const [session, setSession] = useState<QuizSessionOut | null>(null);
  const [token, setToken] = useState<string>('');
  const [currentQuestionIndex, setCurrentQuestionIndex] = useState<number>(0);
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [locked, setLocked] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<ActiveFeedback | null>(null);
  const [currentScore, setCurrentScore] = useState<number>(0);
  const [streak, setStreak] = useState<number>(0);
  const [bestStreak, setBestStreak] = useState<number>(0);
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);

  // Емтихан режимі (instant_feedback === false) үшін fallback жауаптар
  const [examAnswers, setExamAnswers] = useState<Record<string, string[]>>({});
  const [submitting, setSubmitting] = useState<boolean>(false);

  // Нәтиже экраны
  const [result, setResult] = useState<QuizAttemptOut | null>(null);
  const [reviewFilter, setReviewFilter] = useState<'all' | 'mistakes'>('all');

  const advanceTimerRef = useRef<number | null>(null);
  const hiddenSinceRef = useRef<number | null>(null);
  const submittingRef = useRef<boolean>(false);
  const isMountedRef = useRef<boolean>(true);

  const isQuizizzMode = session ? session.settings?.instant_feedback !== false : true;

  const clearAdvanceTimer = useCallback(() => {
    if (advanceTimerRef.current !== null) {
      window.clearTimeout(advanceTimerRef.current);
      advanceTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      clearAdvanceTimer();
    };
  }, [clearAdvanceTimer]);

  // Сессияны жүктеу немесе қалпына келтіру
  useEffect(() => {
    if (!shareCode) return;

    const init = async () => {
      try {
        const savedRaw = sessionStorage.getItem(storageKey);
        if (savedRaw) {
          const saved: StoredSession = JSON.parse(savedRaw);
          try {
            const resumed = await testService.resumePublicAttempt(
              saved.attempt_id,
              saved.session_token
            );
            if (!isMountedRef.current) return;

            const answeredSet = new Set(resumed.answered_item_ids || []);
            const nextIdx = resumed.items.findIndex((it) => !answeredSet.has(it.id));

            setSession(resumed);
            setToken(saved.session_token);
            setCurrentScore(resumed.current_score ?? 0);
            setStreak(resumed.streak ?? 0);
            setBestStreak(resumed.best_streak ?? 0);
            setSecondsLeft(resumed.remaining_seconds);
            setSelectedKeys([]);
            setLocked(false);
            setFeedback(null);

            if (nextIdx === -1 && resumed.items.length > 0) {
              // Барлық сұраққа жауап берілген болса, нәтижені жауып алу
              const finalOut = await resultService.submitPublicAttempt(
                resumed.attempt_id,
                saved.session_token,
                { answers: [] }
              );
              if (!isMountedRef.current) return;
              sessionStorage.removeItem(storageKey);
              setResult(finalOut);
              setStep('result');
              return;
            }

            setCurrentQuestionIndex(Math.max(0, nextIdx));
            setStep('testing');
            return;
          } catch {
            sessionStorage.removeItem(storageKey);
          }
        }

        const info = await testService.getPublicQuizInfo(shareCode);
        if (!isMountedRef.current) return;
        setQuizInfo(info);
        setStep('intro');
      } catch (e: unknown) {
        if (!isMountedRef.current) return;
        setErrorText(
          e instanceof Error ? e.message : 'Сервермен байланыс орнату мүмкін болмады'
        );
        setStep('error');
      }
    };

    init();
  }, [shareCode, storageKey]);

  const handleStart = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!shareCode || !participantName.trim() || starting) return;

    setStarting(true);
    setErrorText('');
    try {
      const newSession = await testService.startPublicQuiz(
        shareCode,
        participantName.trim()
      );
      if (!isMountedRef.current) return;

      const sessionToken = newSession.session_token || '';
      sessionStorage.setItem(
        storageKey,
        JSON.stringify({
          attempt_id: newSession.attempt_id,
          session_token: sessionToken,
        } satisfies StoredSession)
      );

      setSession(newSession);
      setToken(sessionToken);
      setCurrentQuestionIndex(0);
      setSelectedKeys([]);
      setLocked(false);
      setFeedback(null);
      setExamAnswers({});
      setCurrentScore(0);
      setStreak(0);
      setBestStreak(0);
      setSecondsLeft(newSession.remaining_seconds);
      setStep('testing');
    } catch (e: unknown) {
      if (!isMountedRef.current) return;
      setErrorText(e instanceof Error ? e.message : 'Тестті бастау мүмкін болмады');
    } finally {
      if (isMountedRef.current) setStarting(false);
    }
  };

  // Емтихан режимінде немесе уақыт біткенде толық жіберу
  const handleExamSubmit = useCallback(
    async (overrideAnswers?: Record<string, string[]>) => {
      if (!session || submittingRef.current) return;
      clearAdvanceTimer();
      submittingRef.current = true;
      setSubmitting(true);
      setErrorText('');

      const finalMap = overrideAnswers || examAnswers;
      try {
        const payload: QuizSubmitPayload = {
          answers: session.items.map((item) => ({
            item_id: item.id,
            selected_keys: finalMap[item.id] || [],
          })),
        };
        const attemptResult = await resultService.submitPublicAttempt(
          session.attempt_id,
          token,
          payload
        );
        if (!isMountedRef.current) return;
        sessionStorage.removeItem(storageKey);
        setResult(attemptResult);
        setStep('result');
      } catch (e: unknown) {
        if (!isMountedRef.current) return;
        setErrorText(
          e instanceof Error ? e.message : 'Жауаптарды жіберу кезінде қате шықты'
        );
      } finally {
        submittingRef.current = false;
        if (isMountedRef.current) setSubmitting(false);
      }
    },
    [session, examAnswers, token, storageKey, clearAdvanceTimer]
  );

  // Белсенді сессия heartbeat (әр 25с)
  useEffect(() => {
    if (step !== 'testing' || !session?.attempt_id || !token || submitting) return;
    const attemptId = session.attempt_id;
    let active = true;

    const sendHeartbeat = async () => {
      if (!active || submittingRef.current) return;
      if (
        document.visibilityState === 'hidden' &&
        hiddenSinceRef.current !== null &&
        Date.now() - hiddenSinceRef.current > MAX_HIDDEN_HEARTBEAT_MS
      ) {
        return;
      }

      try {
        const res = await resultService.heartbeatPublicAttempt(attemptId, token);
        if (!active || !isMountedRef.current) return;

        if (res.status === 'stopped') {
          clearAdvanceTimer();
          sessionStorage.removeItem(storageKey);
          setErrorText('Тест мұғалім тарапынан тоқтатылды.');
          setStep('error');
          return;
        }
        if (res.status === 'expired') {
          clearAdvanceTimer();
          sessionStorage.removeItem(storageKey);
          setErrorText('Тестке берілген уақыт аяқталды.');
          setStep('error');
          return;
        }
        if (res.status === 'abandoned') {
          clearAdvanceTimer();
          sessionStorage.removeItem(storageKey);
          setErrorText('Тест сессиясы ұзақ белсенді болмағандықтан үзілді.');
          setStep('error');
          return;
        }
        if (typeof res.remaining_seconds === 'number') {
          setSecondsLeft(res.remaining_seconds);
        }
      } catch {
        // уақытша желілік кідірісті елемеу
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        if (hiddenSinceRef.current === null) {
          hiddenSinceRef.current = Date.now();
        }
      } else {
        hiddenSinceRef.current = null;
        sendHeartbeat();
      }
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    const interval = window.setInterval(sendHeartbeat, HEARTBEAT_INTERVAL_MS);

    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.clearInterval(interval);
    };
  }, [step, session?.attempt_id, token, submitting, storageKey, clearAdvanceTimer]);

  // Бетті кездейсоқ жауып қоюдан қорғау
  useEffect(() => {
    if (step !== 'testing' || submitting) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [step, submitting]);

  // Уақыт шектеуі таймері
  useEffect(() => {
    if (step !== 'testing' || secondsLeft === null) return;
    if (secondsLeft <= 0) {
      handleExamSubmit();
      return;
    }
    const timer = window.setInterval(() => {
      setSecondsLeft((prev) => (prev !== null && prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [step, secondsLeft, handleExamSubmit]);

  // Quizizz режимі: 1 сұраққа лезде жауап беру және автоматты алға жылжу
  const submitQuizizzAnswer = useCallback(
    async (itemId: string, pickedKeys: string[]) => {
      if (!session || !token || locked || submittingRef.current) return;
      clearAdvanceTimer();
      setLocked(true);
      setErrorText('');

      try {
        const res: QuizSingleAnswerResponse = await questionService.answerPublicQuestion(
          session.attempt_id,
          token,
          itemId,
          pickedKeys
        );
        if (!isMountedRef.current) return;

        setCurrentScore(res.current_score);
        setStreak(res.streak);
        setBestStreak(res.best_streak);

        const pauseMs = res.is_correct ? 2000 : 3000;
        setFeedback({
          isCorrect: res.is_correct,
          isPartial: res.is_partial,
          selectedKeys: res.selected_keys,
          correctKeys: res.correct_keys,
          pointsEarned: res.points_earned,
          streak: res.streak,
          pauseMs,
        });

        advanceTimerRef.current = window.setTimeout(() => {
          if (!isMountedRef.current) return;
          (document.activeElement as HTMLElement | null)?.blur?.();

          // Атомды түрде тазалап, келесі сұраққа немесе нәтижеге өтеміз
          setSelectedKeys([]);
          setLocked(false);
          setFeedback(null);

          if (res.is_finished && res.final_result) {
            sessionStorage.removeItem(storageKey);
            setResult(res.final_result);
            setStep('result');
          } else {
            setCurrentQuestionIndex((idx) =>
              idx < session.items.length - 1 ? idx + 1 : idx
            );
          }
        }, pauseMs);
      } catch (e: unknown) {
        if (!isMountedRef.current) return;
        setLocked(false);
        setErrorText(
          e instanceof Error ? e.message : 'Жауапты жіберу кезінде қате шықты'
        );
      }
    },
    [session, token, locked, clearAdvanceTimer, storageKey]
  );

  // Опцияны басу өңдеушісі
  const handleOptionClick = useCallback(
    (optionKey: string) => {
      if (!session || locked || submitting) return;
      const activeItem = session.items[currentQuestionIndex];
      if (!activeItem) return;

      const isMulti = activeItem.payload.is_multi;

      if (isQuizizzMode) {
        if (!isMulti) {
          setSelectedKeys([optionKey]);
          submitQuizizzAnswer(activeItem.id, [optionKey]);
          return;
        }
        setSelectedKeys((prev) =>
          prev.includes(optionKey)
            ? prev.filter((k) => k !== optionKey)
            : [...prev, optionKey]
        );
        return;
      }

      // Емтихан fallback (instant_feedback === false)
      if (!isMulti) {
        setExamAnswers((prev) => ({ ...prev, [activeItem.id]: [optionKey] }));
      } else {
        setExamAnswers((prev) => {
          const cur = prev[activeItem.id] || [];
          return {
            ...prev,
            [activeItem.id]: cur.includes(optionKey)
              ? cur.filter((k) => k !== optionKey)
              : [...cur, optionKey],
          };
        });
      }
    },
    [
      session,
      locked,
      submitting,
      currentQuestionIndex,
      isQuizizzMode,
      submitQuizizzAnswer,
    ]
  );

  const currentItem = session ? session.items[currentQuestionIndex] : null;
  const totalQuestions = session ? session.items.length : 0;
  const maxPossibleScore = session
    ? session.items.reduce((sum, it) => sum + it.points, 0)
    : 0;

  return (
    <div className="pq-shell">
      <header className="pq-header">
        <div className="pq-logo">
          <span className="pq-logo-dot" aria-hidden="true" />
          <span>equiz</span>
        </div>
        {step === 'testing' && session && (
          <div style={{ fontSize: '0.82rem', fontWeight: 700, color: '#cbd5e1' }}>
            {session.participant_name}
          </div>
        )}
      </header>

      <main className="pq-main">
        {step === 'loading' && (
          <div className="pq-glass-card pq-start-card" style={{ textAlign: 'center' }}>
            Жүктелуде...
          </div>
        )}

        {step === 'error' && (
          <div className="pq-glass-card pq-start-card" style={{ textAlign: 'center' }}>
            <h2 style={{ margin: '0 0 8px', fontSize: '1.35rem', color: '#f87171' }}>
              Қолжетімсіз
            </h2>
            <p style={{ margin: 0, color: '#cbd5e1', lineHeight: 1.5 }}>{errorText}</p>
          </div>
        )}

        {/* 1. БАСТАУ ЭКРАНЫ */}
        {step === 'intro' && quizInfo && (
          <div className="pq-glass-card pq-start-card">
            <h1 className="pq-title">{quizInfo.title}</h1>
            {quizInfo.description && <p className="pq-desc">{quizInfo.description}</p>}

            <div className="pq-badges-row">
              <span className="pq-info-pill">{quizInfo.question_count} сұрақ</span>
              {quizInfo.time_limit_sec && (
                <span className="pq-info-pill accent">
                  ⏱ {Math.ceil(quizInfo.time_limit_sec / 60)} мин
                </span>
              )}
            </div>

            {!quizInfo.is_active ? (
              <div className="pq-error-banner" style={{ marginBottom: 0 }}>
                Бұл тестке қабылдау уақытша жабылған.
              </div>
            ) : (
              <form onSubmit={handleStart}>
                <label htmlFor="pqParticipantName" className="pq-field-label">
                  Атыңды жаз
                </label>
                <input
                  id="pqParticipantName"
                  type="text"
                  required
                  maxLength={100}
                  className="pq-name-input"
                  placeholder="Мысалы: Әлихан"
                  value={participantName}
                  onChange={(e) => setParticipantName(e.target.value)}
                  autoFocus
                />

                {errorText && <div className="pq-error-banner">{errorText}</div>}

                <button
                  type="submit"
                  className="pq-cta-btn"
                  disabled={starting || !participantName.trim()}
                >
                  <span>{starting ? 'Басталуда...' : 'Бастау'}</span>
                </button>
              </form>
            )}
          </div>
        )}

        {/* 2. БЕЛСЕНДІ ТЕСТ ЭКРАНЫ */}
        {step === 'testing' && session && currentItem && (
          <div className="pq-stage" key={currentItem.id}>
            <div className="pq-hud">
              <div className="pq-hud-row">
                <div className="pq-hud-left">
                  <span className="pq-counter-pill">
                    {currentQuestionIndex + 1} / {totalQuestions}
                  </span>
                  {isQuizizzMode && (
                    <span className="pq-score-pill">
                      {currentScore} / {maxPossibleScore}
                    </span>
                  )}
                  {isQuizizzMode && streak >= 2 && (
                    <span className="pq-streak-pill" key={`streak-${streak}`}>
                      🔥 {streak}
                    </span>
                  )}
                </div>

                <div className="pq-hud-right">
                  {secondsLeft !== null && (
                    <span className={`pq-timer-badge ${secondsLeft <= 30 ? 'danger' : ''}`}>
                      {formatTimer(secondsLeft)}
                    </span>
                  )}
                </div>
              </div>

              <div className="pq-progress-track">
                <div
                  className="pq-progress-fill"
                  style={{
                    width: `${Math.round(((currentQuestionIndex + 1) / totalQuestions) * 100)}%`,
                  }}
                />
              </div>
            </div>

            {/* Сұрақ карточкасы */}
            <div className="pq-glass-card pq-question-card">
              {currentItem.payload.is_multi && (
                <span className="pq-multi-chip">☑ Бірнеше жауап</span>
              )}

              {currentItem.payload.images && currentItem.payload.images.length > 0 && (
                <div className="pq-q-images">
                  {currentItem.payload.images.map((src, imgIdx) => (
                    <img
                      key={imgIdx}
                      src={resolveAssetUrl(src)}
                      alt={`Сұрақ суреті ${imgIdx + 1}`}
                      className="pq-q-img"
                    />
                  ))}
                </div>
              )}

              {currentItem.payload.question && (
                <h2 className="pq-q-text">{currentItem.payload.question}</h2>
              )}

              {feedback && (
                <div
                  className={`pq-status-line ${
                    feedback.isCorrect
                      ? 'is-correct'
                      : feedback.isPartial
                      ? 'is-partial'
                      : 'is-wrong'
                  }`}
                >
                  {feedback.isCorrect
                    ? `✓ Дұрыс · +${feedback.pointsEarned} ұпай`
                    : feedback.isPartial
                    ? `◐ Ішінара · +${feedback.pointsEarned} ұпай`
                    : '✕ Қате жауап'}
                  {feedback.streak >= 2 && ` · 🔥 ${feedback.streak}`}
                </div>
              )}

              {feedback && (
                <div className="pq-advance-track" aria-hidden="true">
                  <div
                    key={`bar-${currentItem.id}`}
                    className={`pq-advance-fill ${feedback.isCorrect ? '' : 'is-wrong'}`}
                    style={{ '--pq-pause-ms': `${feedback.pauseMs}ms` } as React.CSSProperties}
                  />
                </div>
              )}
            </div>

            {/* Түрлі-түсті нұсқалар торы (option_order бойынша араластырылған) */}
            {(() => {
              const allOptionKeys = Object.keys(currentItem.payload.options);
              const rawOrder = currentItem.payload.option_order;
              const orderedKeys =
                Array.isArray(rawOrder) && rawOrder.length > 0
                  ? [
                      ...rawOrder.filter((k) => k in currentItem.payload.options),
                      ...allOptionKeys.filter((k) => !rawOrder.includes(k)),
                    ]
                  : allOptionKeys;
              const isMulti = currentItem.payload.is_multi;
              const activeSelected = isQuizizzMode
                ? selectedKeys
                : examAnswers[currentItem.id] || [];

              return (
                <>
                  <div className="pq-options-grid">
                    {orderedKeys.map((originalKey, optIdx) => {
                      const text = currentItem.payload.options[originalKey];
                      const displayLetter =
                        optIdx < 26 ? String.fromCharCode(65 + optIdx) : originalKey;
                      const toneIdx = optIdx % 5;
                      const isPicked = feedback
                        ? feedback.selectedKeys.includes(originalKey)
                        : activeSelected.includes(originalKey);

                      let fbClass = '';
                      let fbIcon: React.ReactNode = null;

                      if (feedback) {
                        const isRight = feedback.correctKeys.includes(originalKey);
                        const wasPicked = feedback.selectedKeys.includes(originalKey);

                        if (isMulti) {
                          if (wasPicked && isRight) {
                            fbClass = 'fb-correct';
                            fbIcon = <span className="pq-opt-badge">✓ Дұрыс</span>;
                          } else if (wasPicked && !isRight) {
                            fbClass = 'fb-wrong';
                            fbIcon = <span className="pq-opt-badge">✕ Қате</span>;
                          } else if (!wasPicked && isRight) {
                            fbClass = 'fb-missed';
                            fbIcon = <span className="pq-opt-badge">Дұрыс</span>;
                          } else {
                            fbClass = 'fb-dimmed';
                          }
                        } else {
                          if (isRight) {
                            fbClass = 'fb-correct';
                            fbIcon = <span className="pq-opt-badge">✓</span>;
                          } else if (wasPicked && !isRight) {
                            fbClass = 'fb-wrong';
                            fbIcon = <span className="pq-opt-badge">✕</span>;
                          } else {
                            fbClass = 'fb-dimmed';
                          }
                        }
                      }

                      return (
                        <button
                          key={originalKey}
                          type="button"
                          disabled={locked || submitting}
                          className={`pq-opt-btn tone-${toneIdx} ${
                            !feedback && isPicked ? 'is-picked' : ''
                          } ${fbClass}`}
                          onClick={() => handleOptionClick(originalKey)}
                        >
                          <span className="pq-opt-main">
                            {isMulti ? (
                              <span className="pq-opt-checkbox" aria-hidden="true">
                                {isPicked && (
                                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round">
                                    <polyline points="20 6 9 17 4 12" />
                                  </svg>
                                )}
                              </span>
                            ) : (
                              <span className="pq-opt-letter">{displayLetter}</span>
                            )}
                            <span className="pq-opt-text">{text}</span>
                          </span>
                          {fbIcon}
                        </button>
                      );
                    })}
                  </div>

                  {/* Quizizz режимі: тек көп жауапты сұрақта ғана «Жауап беру» батырмасы */}
                  {isQuizizzMode && isMulti && !feedback && (
                    <div className="pq-multi-submit-wrap">
                      <button
                        type="button"
                        className="pq-cta-btn"
                        disabled={selectedKeys.length === 0 || locked}
                        onClick={() => submitQuizizzAnswer(currentItem.id, selectedKeys)}
                      >
                        {locked ? 'Тексерілуде...' : 'Жауап беру'}
                      </button>
                    </div>
                  )}

                  {/* Емтихан fallback режимі (мұғалім instant_feedback=false қылса ғана) */}
                  {!isQuizizzMode && (
                    <div className="pq-exam-nav">
                      <button
                        type="button"
                        className="pq-exam-prev"
                        disabled={currentQuestionIndex === 0 || submitting}
                        onClick={() =>
                          setCurrentQuestionIndex((idx) => Math.max(0, idx - 1))
                        }
                      >
                        ← Алдыңғы
                      </button>
                      {currentQuestionIndex === totalQuestions - 1 ? (
                        <button
                          type="button"
                          className="pq-cta-btn"
                          style={{ flex: 1 }}
                          disabled={submitting}
                          onClick={() => handleExamSubmit()}
                        >
                          {submitting ? 'Жіберілуде...' : 'Тестті аяқтау'}
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="pq-cta-btn blue"
                          style={{ flex: 1 }}
                          onClick={() =>
                            setCurrentQuestionIndex((idx) =>
                              idx < totalQuestions - 1 ? idx + 1 : idx
                            )
                          }
                        >
                          Келесі →
                        </button>
                      )}
                    </div>
                  )}
                </>
              );
            })()}

            {errorText && <div className="pq-error-banner">{errorText}</div>}
          </div>
        )}

        {/* 3. НӘТИЖЕ ЭКРАНЫ */}
        {step === 'result' && result && (() => {
          const totalCount = result.details.length;
          const correctCount = result.details.filter((d) => d.is_correct).length;
          const score = result.score ?? 0;
          const maxScore = result.max_score ?? 0;
          const pct = maxScore > 0 ? Math.round((score / maxScore) * 100) : 0;

          const ringR = 44;
          const ringC = 2 * Math.PI * ringR;
          const ringOffset = ringC * (1 - pct / 100);

          const indexedDetails = result.details.map((item, idx) => ({ item, num: idx + 1 }));
          const mistakeCount = indexedDetails.filter(({ item }) => !item.is_correct).length;
          const displayedReview =
            reviewFilter === 'mistakes'
              ? indexedDetails.filter(({ item }) => !item.is_correct)
              : indexedDetails;

          const handlePlayAgain = () => {
            clearAdvanceTimer();
            setResult(null);
            setSession(null);
            setCurrentQuestionIndex(0);
            setSelectedKeys([]);
            setLocked(false);
            setFeedback(null);
            setExamAnswers({});
            setCurrentScore(0);
            setStreak(0);
            setBestStreak(0);
            setReviewFilter('all');
            setStep('intro');
          };

          return (
            <div className="pq-result-wrap">
              <div className="pq-glass-card pq-result-hero">
                <div style={{ fontSize: '0.86rem', fontWeight: 700, color: '#93c5fd' }}>
                  {result.deck_title}
                </div>
                <h2 className="pq-result-name">Жарайсың, {result.participant_name}!</h2>

                <div className="pq-ring-area">
                  <div className="pq-ring-box">
                    <svg className="pq-ring-svg" viewBox="0 0 104 104">
                      <circle className="pq-ring-bg" cx="52" cy="52" r={ringR} />
                      <circle
                        className="pq-ring-val"
                        cx="52"
                        cy="52"
                        r={ringR}
                        strokeDasharray={ringC}
                        strokeDashoffset={ringOffset}
                      />
                    </svg>
                    <span className="pq-ring-pct">{pct}%</span>
                  </div>
                </div>

                <div className="pq-result-stats">
                  <div className="pq-stat-tile">
                    <div className="pq-stat-num">
                      {score} / {maxScore}
                    </div>
                    <div className="pq-stat-lbl">Ұпай</div>
                  </div>
                  <div className="pq-stat-tile">
                    <div className="pq-stat-num">
                      {correctCount} / {totalCount}
                    </div>
                    <div className="pq-stat-lbl">Дұрыс жауап</div>
                  </div>
                  <div className="pq-stat-tile">
                    <div className="pq-stat-num">🔥 {bestStreak}</div>
                    <div className="pq-stat-lbl">Үздік серия</div>
                  </div>
                  <div className="pq-stat-tile">
                    <div className="pq-stat-num">{formatDuration(result.duration_seconds)}</div>
                    <div className="pq-stat-lbl">Уақыт</div>
                  </div>
                </div>

                <div style={{ marginTop: 18 }}>
                  <button type="button" className="pq-cta-btn blue" onClick={handlePlayAgain}>
                    Қайта тапсыру
                  </button>
                </div>
              </div>

              {result.details.length > 0 && (
                <div className="pq-glass-card">
                  <div className="pq-review-head">
                    <h3 className="pq-review-title">Сұрақтар талдауы ({totalCount})</h3>

                    {mistakeCount > 0 && (
                      <div className="pq-filter-group">
                        <button
                          type="button"
                          className={`pq-filter-btn ${reviewFilter === 'all' ? 'active' : ''}`}
                          onClick={() => setReviewFilter('all')}
                        >
                          Барлығы ({totalCount})
                        </button>
                        <button
                          type="button"
                          className={`pq-filter-btn ${reviewFilter === 'mistakes' ? 'active' : ''}`}
                          onClick={() => setReviewFilter('mistakes')}
                        >
                          Тек қателер ({mistakeCount})
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="pq-review-list">
                    {displayedReview.map(({ item: q, num }) => {
                      const statusCls = q.is_correct
                        ? 'is-correct'
                        : q.is_partial
                        ? 'is-partial'
                        : 'is-wrong';
                      const statusText = q.is_correct
                        ? `✓ Дұрыс · ${q.points_earned}/${q.max_points}`
                        : q.is_partial
                        ? `◐ Ішінара · ${q.points_earned}/${q.max_points}`
                        : `✕ Қате · 0/${q.max_points}`;

                      return (
                        <div key={q.item_id} className={`pq-rev-item ${statusCls}`}>
                          <div className="pq-rev-top">
                            <div className="pq-rev-q">
                              {num}. {q.question}
                            </div>
                            <span className={`pq-rev-badge ${statusCls}`}>{statusText}</span>
                          </div>

                          {q.images && q.images.length > 0 && (
                            <div className="pq-q-images" style={{ marginBottom: 8 }}>
                              {q.images.map((src, imgIdx) => (
                                <img
                                  key={imgIdx}
                                  src={resolveAssetUrl(src)}
                                  alt={`Сұрақ суреті ${imgIdx + 1}`}
                                  className="pq-q-img"
                                />
                              ))}
                            </div>
                          )}

                          {Object.entries(q.options).map(([letter, text]) => {
                            const isRight = q.correct_keys.includes(letter);
                            const isPicked = q.selected_keys.includes(letter);
                            let cls = 'pq-rev-opt';
                            let tag = '';

                            if (isPicked && isRight) {
                              cls += ' ok';
                              tag = '✓ Сіз таңдадыңыз';
                            } else if (isPicked && !isRight) {
                              cls += ' bad';
                              tag = '✕ Сіздің жауабыңыз';
                            } else if (!isPicked && isRight) {
                              cls += q.is_partial ? ' missed' : ' ok';
                              tag = '✓ Дұрыс жауап';
                            }

                            return (
                              <div key={letter} className={cls}>
                                <span>
                                  <strong>{letter})</strong> {text}
                                </span>
                                {tag && (
                                  <span style={{ fontSize: '0.78rem', whiteSpace: 'nowrap' }}>
                                    {tag}
                                  </span>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          );
        })()}
      </main>
    </div>
  );
};

export default PublicQuiz;
