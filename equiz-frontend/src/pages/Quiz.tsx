import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import type { QuizSessionOut, QuizSubmitPayload } from '../types';
import { testService } from '../services/test.service';
import { questionService } from '../services/question.service';
import { resultService } from '../services/result.service';
import { resolveAssetUrl } from '../config/env';

function formatTimer(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

interface CheckedQuestionState {
  isCorrect: boolean;
  isPartial: boolean;
  correctKeys: string[];
  selectedKeys: string[];
}

const HEARTBEAT_INTERVAL_MS = 25_000;
const MAX_HIDDEN_HEARTBEAT_MS = 2 * 60 * 1000;

const Quiz: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();

  const [session, setSession] = useState<QuizSessionOut | null>(null);
  const [currentIdx, setCurrentIdx] = useState(0);
  const [answers, setAnswers] = useState<Record<string, string[]>>({});
  const [checkedMap, setCheckedMap] = useState<Record<string, CheckedQuestionState>>({});
  const [checkingAnswer, setCheckingAnswer] = useState(false);
  const [autoAdvance, setAutoAdvance] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const autoSubmittedRef = useRef(false);
  const autoAdvanceTimerRef = useRef<number | null>(null);
  const hiddenSinceRef = useRef<number | null>(null);

  const storageKey = id ? `equiz_end_at_${id}` : '';
  const isPracticeMode = Boolean(session?.settings?.instant_feedback);

  const clearAutoAdvanceTimer = useCallback(() => {
    if (autoAdvanceTimerRef.current !== null) {
      window.clearTimeout(autoAdvanceTimerRef.current);
      autoAdvanceTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => clearAutoAdvanceTimer();
  }, [clearAutoAdvanceTimer]);

  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    testService
      .getQuizSession(id, controller.signal)
      .then((data) => {
        setSession(data);
        const limitSec = data.settings?.time_limit_sec;
        if (limitSec && limitSec > 0) {
          const savedEnd = Number(sessionStorage.getItem(`equiz_end_at_${id}`));
          const endAt =
            savedEnd && savedEnd > Date.now()
              ? savedEnd
              : Date.now() + limitSec * 1000;
          sessionStorage.setItem(`equiz_end_at_${id}`, String(endAt));
          setSecondsLeft(Math.max(0, Math.ceil((endAt - Date.now()) / 1000)));
        }
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError(err instanceof Error ? err.message : 'Тест табылмады');
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });

    return () => controller.abort();
  }, [id]);

  const handleSubmit = useCallback(async (overrideAnswers?: Record<string, string[]>) => {
    if (!session || !id || autoSubmittedRef.current) return;
    clearAutoAdvanceTimer();
    autoSubmittedRef.current = true;
    setSubmitting(true);
    setError(null);
    if (storageKey) sessionStorage.removeItem(storageKey);

    const finalAnswers = overrideAnswers || answers;

    try {
      const payload: QuizSubmitPayload = {
        attempt_id: session.attempt_id,
        answers: session.items.map((item) => ({
          item_id: item.id,
          selected_keys: finalAnswers[item.id] || [],
        })),
      };
      const attempt = await resultService.submitPublicAttempt(
        session.attempt_id,
        session.session_token ?? '',
        payload
      );
      navigate(`/result/${attempt.id ?? attempt.attempt_id}`);
    } catch (err) {
      autoSubmittedRef.current = false;
      setError(err instanceof Error ? err.message : 'Сервермен байланыс жоқ');
      setSubmitting(false);
    }
  }, [session, id, answers, navigate, storageKey, clearAutoAdvanceTimer]);

  // Белсенді сессия heartbeat (әр 25с) + visibility бақылау
  useEffect(() => {
    if (!session?.attempt_id || !session.session_token || submitting) return;
    const attemptId = session.attempt_id;
    const sessionToken = session.session_token;
    let active = true;

    const sendBeat = async () => {
      if (!active || autoSubmittedRef.current) return;
      if (
        document.visibilityState === 'hidden' &&
        hiddenSinceRef.current !== null &&
        Date.now() - hiddenSinceRef.current > MAX_HIDDEN_HEARTBEAT_MS
      ) {
        return;
      }
      try {
        const res = await resultService.heartbeatPublicAttempt(attemptId, sessionToken);
        if (!active) return;
        if (res.status === 'stopped') {
          if (storageKey) sessionStorage.removeItem(storageKey);
          setError('Тест сессиясы тоқтатылды');
          setSession(null);
        } else if (res.status === 'expired') {
          if (storageKey) sessionStorage.removeItem(storageKey);
          setError('Тест уақыты аяқталды');
          setSession(null);
        }
      } catch {
        // ignore transient network errors
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        if (hiddenSinceRef.current === null) {
          hiddenSinceRef.current = Date.now();
        }
      } else {
        hiddenSinceRef.current = null;
        sendBeat();
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    const interval = window.setInterval(sendBeat, HEARTBEAT_INTERVAL_MS);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', handleVisibility);
      window.clearInterval(interval);
    };
  }, [session?.attempt_id, session?.session_token, submitting, storageKey]);

  // Кездейсоқ жабудан қорғау
  useEffect(() => {
    if (!session || submitting) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [session, submitting]);

  // Кері санақ таймері
  useEffect(() => {
    if (!session?.settings?.time_limit_sec || !storageKey) return;

    const tick = () => {
      const endAt = Number(sessionStorage.getItem(storageKey));
      if (!endAt) return;
      const left = Math.max(0, Math.ceil((endAt - Date.now()) / 1000));
      setSecondsLeft(left);
      if (left === 0 && !autoSubmittedRef.current) {
        handleSubmit();
      }
    };

    const timer = window.setInterval(tick, 500);
    return () => window.clearInterval(timer);
  }, [session, storageKey, handleSubmit]);

  const handleExit = () => {
    clearAutoAdvanceTimer();
    if (storageKey) sessionStorage.removeItem(storageKey);
    navigate('/');
  };

  const goNextOrFinish = useCallback(
    (updatedAnswers?: Record<string, string[]>) => {
      clearAutoAdvanceTimer();
      if (!session) return;
      if (currentIdx < session.items.length - 1) {
        setCurrentIdx((i) => i + 1);
      } else {
        handleSubmit(updatedAnswers);
      }
    },
    [session, currentIdx, handleSubmit, clearAutoAdvanceTimer]
  );

  const runInstantCheck = useCallback(
    async (
      itemId: string,
      selected: string[],
      updatedAnswers: Record<string, string[]>
    ) => {
      if (!session || !session.session_token || checkingAnswer) return;
      setCheckingAnswer(true);
      try {
        const res = await questionService.checkPublicAnswer(
          session.attempt_id,
          session.session_token,
          itemId,
          selected
        );
        const correctKeys = Array.isArray(res.correct_keys) ? res.correct_keys : [];
        const isCorrect = Boolean(res.is_correct);
        const isPartial = Boolean(res.is_partial);

        setCheckedMap((prev) => ({
          ...prev,
          [itemId]: {
            isCorrect,
            isPartial,
            correctKeys,
            selectedKeys: selected,
          },
        }));

        if (autoAdvance) {
          clearAutoAdvanceTimer();
          autoAdvanceTimerRef.current = window.setTimeout(() => {
            goNextOrFinish(updatedAnswers);
          }, 2200);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Тексеру қатесі');
      } finally {
        setCheckingAnswer(false);
      }
    },
    [session, checkingAnswer, autoAdvance, clearAutoAdvanceTimer, goNextOrFinish]
  );

  const toggleOption = (itemId: string, key: string, isMulti: boolean) => {
    if (!session || submitting || checkingAnswer || checkedMap[itemId]) return;

    if (!isMulti) {
      const nextSelected = isPracticeMode
        ? [key]
        : (answers[itemId] || []).includes(key)
        ? []
        : [key];
      const updated = { ...answers, [itemId]: nextSelected };
      setAnswers(updated);
      if (isPracticeMode && nextSelected.length > 0) {
        runInstantCheck(itemId, nextSelected, updated);
      }
      return;
    }

    setAnswers((prev) => {
      const current = prev[itemId] || [];
      const exists = current.includes(key);
      return {
        ...prev,
        [itemId]: exists ? current.filter((k) => k !== key) : [...current, key],
      };
    });
  };

  if (loading) {
    return (
      <div className="eq-quiz-page">
        <div className="eq-quiz-empty">Жүктелуде...</div>
      </div>
    );
  }

  if (error || !session) {
    return (
      <div className="eq-quiz-page">
        <div className="eq-quiz-card" style={{ textAlign: 'center', maxWidth: 480, margin: '60px auto' }}>
          <p style={{ color: 'var(--color-wrong, #dc2626)', fontWeight: 600, marginBottom: 16 }}>
            {error || 'Тест табылмады'}
          </p>
          <button type="button" className="eq-btn-primary" onClick={handleExit}>
            Басты бетке оралу
          </button>
        </div>
      </div>
    );
  }

  const currentItem = session.items[currentIdx];
  const selectedKeys = answers[currentItem.id] || [];
  const checkedState = checkedMap[currentItem.id] || null;
  const answeredCount = session.items.filter((i) => (answers[i.id] || []).length > 0).length;
  const progressPercent = Math.round(((currentIdx + 1) / session.items.length) * 100);
  const isLast = currentIdx === session.items.length - 1;
  const isDangerTime = secondsLeft !== null && secondsLeft <= 60;

  return (
    <div className="eq-quiz-page">
      <style>{`
        .eq-quiz-page {
          min-height: 100vh;
          background: #f6f9fe;
          color: #0f172a;
          font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
          padding: 24px 16px 64px;
        }
        .eq-quiz-wrap {
          max-width: 780px;
          margin: 0 auto;
        }
        .eq-quiz-top {
          display: flex;
          justify-content: space-between;
          align-items: center;
          margin-bottom: 14px;
          gap: 12px;
          flex-wrap: wrap;
        }
        .eq-back-btn {
          background: #ffffff;
          border: 1px solid #e2e8f0;
          border-radius: 999px;
          padding: 8px 16px;
          font-size: 0.88rem;
          font-weight: 600;
          cursor: pointer;
          color: #1e293b;
          transition: all var(--eq-transition, 180ms ease);
        }
        .eq-back-btn:hover { background: var(--color-neutral-bg, #f8fafc); }
        .eq-quiz-title {
          font-size: 0.95rem;
          font-weight: 700;
          color: var(--color-neutral, #475569);
        }
        .eq-top-right {
          display: flex;
          align-items: center;
          gap: 10px;
          flex-wrap: wrap;
        }
        .eq-auto-toggle {
          border: 1px solid #cbd5e1;
          background: #ffffff;
          color: var(--color-neutral, #475569);
          padding: 6px 11px;
          border-radius: 999px;
          font-size: 0.78rem;
          font-weight: 600;
          cursor: pointer;
          transition: all var(--eq-transition, 180ms ease);
        }
        .eq-auto-toggle.on {
          border-color: var(--color-primary, #2563eb);
          background: var(--color-primary-bg, #dbeafe);
          color: var(--color-primary, #2563eb);
        }
        .eq-timer-pill {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          background: var(--color-primary-soft, #eff6ff);
          color: var(--color-primary, #2563eb);
          border: 1px solid var(--color-primary-bg, #dbeafe);
          padding: 6px 12px;
          border-radius: 999px;
          font-size: 0.88rem;
          font-weight: 700;
          font-variant-numeric: tabular-nums;
        }
        .eq-timer-pill.danger {
          background: var(--color-wrong-bg, #fee2e2);
          color: var(--color-wrong, #dc2626);
          border-color: var(--color-wrong-border, #fca5a5);
        }
        .eq-progress-track {
          width: 100%;
          height: 7px;
          background: #e2e8f0;
          border-radius: 999px;
          overflow: hidden;
          margin-bottom: 18px;
        }
        .eq-progress-fill {
          height: 100%;
          background: var(--color-primary, #2563eb);
          transition: width 220ms ease;
        }
        .eq-quiz-card {
          background: #ffffff;
          border: 1px solid #e2e8f0;
          border-radius: 18px;
          padding: 26px;
          box-shadow: var(--eq-card-shadow, 0 4px 20px rgba(15, 23, 42, 0.04));
        }
        .eq-meta-row {
          display: flex;
          justify-content: space-between;
          align-items: center;
          flex-wrap: wrap;
          gap: 8px;
          margin-bottom: 16px;
        }
        .eq-step-badge {
          font-size: 0.85rem;
          font-weight: 700;
          color: var(--color-neutral, #475569);
        }
        .eq-badges {
          display: flex;
          gap: 8px;
          align-items: center;
          flex-wrap: wrap;
        }
        .eq-pill {
          font-size: 0.78rem;
          font-weight: 700;
          padding: 4px 10px;
          border-radius: 999px;
          background: var(--color-primary-soft, #eff6ff);
          color: var(--color-primary, #2563eb);
        }
        .eq-pill.multi {
          background: var(--color-partial-bg, #fef3c7);
          color: var(--color-partial, #d97706);
          border: 1px solid var(--color-partial-border, #fcd34d);
        }
        .eq-pill.practice {
          background: var(--color-correct-bg, #dcfce7);
          color: var(--color-correct, #16a34a);
        }
        .eq-q-text {
          font-size: 1.2rem;
          font-weight: 700;
          line-height: 1.5;
          margin: 0 0 22px 0;
          white-space: pre-line;
        }
        .eq-options {
          display: flex;
          flex-direction: column;
          gap: 10px;
        }
        .eq-opt-btn {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 14px;
          width: 100%;
          padding: 14px 16px;
          background: #ffffff;
          border: 1.5px solid #e2e8f0;
          border-radius: 12px;
          text-align: left;
          font-size: 0.98rem;
          color: #0f172a;
          cursor: pointer;
          transition: all var(--eq-transition, 180ms ease);
        }
        .eq-opt-left {
          display: flex;
          align-items: center;
          gap: 14px;
          min-width: 0;
        }
        .eq-opt-btn:hover:not(:disabled) {
          border-color: #93c5fd;
          background: var(--color-neutral-bg, #f8fafc);
        }
        .eq-opt-btn.selected {
          border-color: var(--color-primary, #2563eb);
          background: var(--color-primary-bg, #dbeafe);
          font-weight: 600;
        }
        .eq-opt-btn.state-correct {
          border-color: var(--color-correct, #16a34a) !important;
          background: var(--color-correct-bg, #dcfce7) !important;
          color: var(--color-correct-text, #14532d) !important;
          font-weight: 600;
        }
        .eq-opt-btn.state-wrong {
          border-color: var(--color-wrong, #dc2626) !important;
          background: var(--color-wrong-bg, #fee2e2) !important;
          color: var(--color-wrong-text, #7f1d1d) !important;
          font-weight: 600;
        }
        .eq-opt-btn.state-missed {
          border-color: var(--color-partial, #d97706) !important;
          background: var(--color-partial-bg, #fef3c7) !important;
          color: var(--color-partial-text, #78350f) !important;
          font-weight: 600;
        }
        .eq-opt-btn.state-muted {
          border-color: #e2e8f0 !important;
          background: var(--color-neutral-bg, #f8fafc) !important;
          color: var(--color-neutral, #475569) !important;
          opacity: 0.66;
        }
        .eq-keycap {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          min-width: 30px;
          height: 30px;
          border-radius: 8px;
          background: #f1f5f9;
          color: var(--color-neutral, #475569);
          font-weight: 700;
          font-size: 0.85rem;
          border: 1px solid #e2e8f0;
          flex-shrink: 0;
          transition: all var(--eq-transition, 180ms ease);
        }
        .eq-checkbox {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          width: 24px;
          height: 24px;
          border-radius: 7px;
          border: 2px solid #cbd5e1;
          background: #ffffff;
          color: #ffffff;
          flex-shrink: 0;
          transition: all var(--eq-transition, 180ms ease);
        }
        .eq-opt-btn.selected .eq-keycap,
        .eq-opt-btn.selected .eq-checkbox {
          background: var(--color-primary, #2563eb);
          color: #ffffff;
          border-color: var(--color-primary, #2563eb);
        }
        .eq-opt-btn.state-correct .eq-keycap,
        .eq-opt-btn.state-correct .eq-checkbox {
          background: var(--color-correct, #16a34a);
          color: #ffffff;
          border-color: var(--color-correct, #16a34a);
        }
        .eq-opt-btn.state-wrong .eq-keycap,
        .eq-opt-btn.state-wrong .eq-checkbox {
          background: var(--color-wrong, #dc2626);
          color: #ffffff;
          border-color: var(--color-wrong, #dc2626);
        }
        .eq-opt-btn.state-missed .eq-keycap,
        .eq-opt-btn.state-missed .eq-checkbox {
          background: var(--color-partial, #d97706);
          color: #ffffff;
          border-color: var(--color-partial, #d97706);
        }
        .eq-opt-tag {
          font-size: 0.76rem;
          font-weight: 700;
          padding: 3px 9px;
          border-radius: 999px;
          white-space: nowrap;
          flex-shrink: 0;
        }
        .eq-opt-tag.correct { background: #bbf7d0; color: #14532d; }
        .eq-opt-tag.wrong { background: #fecaca; color: #7f1d1d; }
        .eq-opt-tag.missed { background: #fde68a; color: #78350f; }
        .eq-feedback-box {
          margin-top: 16px;
          padding: 12px 16px;
          border-radius: 12px;
          font-size: 0.92rem;
          font-weight: 700;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          flex-wrap: wrap;
        }
        .eq-feedback-box.ok {
          background: var(--color-correct-bg, #dcfce7);
          color: var(--color-correct, #16a34a);
          border: 1px solid var(--color-correct-border, #86efac);
        }
        .eq-feedback-box.partial {
          background: var(--color-partial-bg, #fef3c7);
          color: var(--color-partial, #d97706);
          border: 1px solid var(--color-partial-border, #fcd34d);
        }
        .eq-feedback-box.bad {
          background: var(--color-wrong-bg, #fee2e2);
          color: var(--color-wrong, #dc2626);
          border: 1px solid var(--color-wrong-border, #fca5a5);
        }
        .eq-nav-row {
          display: flex;
          justify-content: space-between;
          align-items: center;
          margin-top: 24px;
          gap: 12px;
        }
        .eq-btn-secondary {
          background: #ffffff;
          border: 1px solid #cbd5e1;
          color: #0f172a;
          padding: 10px 18px;
          border-radius: 10px;
          font-weight: 600;
          cursor: pointer;
          transition: all var(--eq-transition, 180ms ease);
        }
        .eq-btn-secondary:disabled { opacity: 0.4; cursor: not-allowed; }
        .eq-btn-primary {
          background: var(--color-primary, #2563eb);
          color: #ffffff;
          border: none;
          padding: 11px 22px;
          border-radius: 10px;
          font-weight: 600;
          cursor: pointer;
          transition: all var(--eq-transition, 180ms ease);
        }
        .eq-btn-primary:hover:not(:disabled) { background: var(--color-primary-hover, #1d4ed8); }
        .eq-btn-primary:disabled { opacity: 0.55; cursor: not-allowed; }
        .eq-dots-nav {
          display: flex;
          flex-wrap: wrap;
          gap: 6px;
          margin-top: 18px;
          justify-content: center;
        }
        .eq-dot {
          width: 32px;
          height: 32px;
          border-radius: 8px;
          border: 1px solid #e2e8f0;
          background: #ffffff;
          font-size: 0.8rem;
          font-weight: 600;
          color: #64748b;
          cursor: pointer;
          transition: all var(--eq-transition, 180ms ease);
        }
        .eq-dot.current {
          border-color: var(--color-primary, #2563eb);
          color: var(--color-primary, #2563eb);
          background: var(--color-primary-soft, #eff6ff);
        }
        .eq-dot.done {
          background: var(--color-primary, #2563eb);
          color: #ffffff;
          border-color: var(--color-primary, #2563eb);
        }
        .eq-quiz-empty { text-align: center; padding: 60px; color: #64748b; }
      `}</style>

      <div className="eq-quiz-wrap">
        <div className="eq-quiz-top">
          <button type="button" className="eq-back-btn" onClick={handleExit}>
            ← Шығу
          </button>
          <span className="eq-quiz-title">{session.title}</span>
          <div className="eq-top-right">
            {isPracticeMode && (
              <button
                type="button"
                className={`eq-auto-toggle ${autoAdvance ? 'on' : ''}`}
                onClick={() => {
                  clearAutoAdvanceTimer();
                  setAutoAdvance((v) => !v);
                }}
              >
                Авто-өту: {autoAdvance ? 'Қосулы (2.2с)' : 'Өшірулі'}
              </button>
            )}
            {secondsLeft !== null && (
              <span className={`eq-timer-pill ${isDangerTime ? 'danger' : ''}`}>
                ⏱ {formatTimer(secondsLeft)}
              </span>
            )}
            <span className="eq-step-badge">
              {answeredCount}/{session.items.length}
            </span>
          </div>
        </div>

        <div className="eq-progress-track">
          <div className="eq-progress-fill" style={{ width: `${progressPercent}%` }} />
        </div>

        {error && (
          <div
            style={{
              background: 'var(--color-wrong-bg, #fee2e2)',
              color: 'var(--color-wrong, #dc2626)',
              padding: 12,
              borderRadius: 10,
              marginBottom: 14,
              fontWeight: 600,
            }}
          >
            {error}
          </div>
        )}

        <div className="eq-quiz-card">
          <div className="eq-meta-row">
            <span className="eq-step-badge">
              Сұрақ {currentIdx + 1} / {session.items.length}
            </span>
            <div className="eq-badges">
              {isPracticeMode && <span className="eq-pill practice">Жаттығу</span>}
              {currentItem.payload.is_multi && (
                <span className="eq-pill multi">☑ Бірнеше жауап</span>
              )}
              <span className="eq-pill">{currentItem.points} ұпай</span>
            </div>
          </div>

          {currentItem.payload.images && currentItem.payload.images.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, marginBottom: 16 }}>
              {currentItem.payload.images.map((src, imgIdx) => (
                <img
                  key={imgIdx}
                  src={resolveAssetUrl(src)}
                  alt={`Сұрақ суреті ${imgIdx + 1}`}
                  className="max-h-72 object-contain rounded-lg"
                  style={{ maxWidth: '100%', maxHeight: '18rem', borderRadius: '0.5rem', border: '1px solid #e2e8f0', objectFit: 'contain' }}
                />
              ))}
            </div>
          )}

          {currentItem.payload.question && (
            <h2 className="eq-q-text">{currentItem.payload.question}</h2>
          )}

          <div className="eq-options">
            {Object.entries(currentItem.payload.options).map(([letter, text]) => {
              const isSelected = selectedKeys.includes(letter);
              let stateClass = '';
              let tagLabel: { text: string; cls: 'correct' | 'wrong' | 'missed' } | null = null;

              if (checkedState) {
                const isRight = checkedState.correctKeys.includes(letter);
                const wasPicked = checkedState.selectedKeys.includes(letter);
                if (wasPicked && isRight) {
                  stateClass = 'state-correct';
                  tagLabel = { text: '✓ Дұрыс', cls: 'correct' };
                } else if (wasPicked && !isRight) {
                  stateClass = 'state-wrong';
                  tagLabel = { text: '✕ Қате', cls: 'wrong' };
                } else if (!wasPicked && isRight) {
                  stateClass = 'state-missed';
                  tagLabel = { text: 'Дұрыс нұсқа', cls: 'missed' };
                } else {
                  stateClass = 'state-muted';
                }
              }

              return (
                <button
                  key={letter}
                  type="button"
                  disabled={Boolean(checkedState) || checkingAnswer}
                  className={`eq-opt-btn ${!checkedState && isSelected ? 'selected' : ''} ${stateClass}`}
                  onClick={() =>
                    toggleOption(currentItem.id, letter, currentItem.payload.is_multi)
                  }
                >
                  <span className="eq-opt-left">
                    {currentItem.payload.is_multi ? (
                      <span className="eq-checkbox" aria-hidden="true">
                        {(checkedState ? checkedState.selectedKeys.includes(letter) : isSelected) && (
                          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                            <polyline points="20 6 9 17 4 12" />
                          </svg>
                        )}
                      </span>
                    ) : (
                      <span className="eq-keycap">{letter}</span>
                    )}
                    <span>{text}</span>
                  </span>
                  {tagLabel && (
                    <span className={`eq-opt-tag ${tagLabel.cls}`}>{tagLabel.text}</span>
                  )}
                </button>
              );
            })}
          </div>

          {checkedState && (
            <div
              className={`eq-feedback-box ${
                checkedState.isCorrect
                  ? 'ok'
                  : checkedState.isPartial
                  ? 'partial'
                  : 'bad'
              }`}
            >
              <span>
                {checkedState.isCorrect
                  ? '✓ Дұрыс жауап!'
                  : checkedState.isPartial
                  ? '◐ Ішінара дұрыс — сарымен белгіленген дұрыс нұсқаға назар аударыңыз'
                  : '✕ Қате — дұрыс нұсқаны есте сақтап алыңыз'}
              </span>
            </div>
          )}

          <div className="eq-nav-row">
            <button
              type="button"
              className="eq-btn-secondary"
              disabled={currentIdx === 0}
              onClick={() => {
                clearAutoAdvanceTimer();
                setCurrentIdx((i) => i - 1);
              }}
            >
              ← Алдыңғы
            </button>

            {isPracticeMode && currentItem.payload.is_multi && !checkedState ? (
              <button
                type="button"
                className="eq-btn-primary"
                disabled={selectedKeys.length === 0 || checkingAnswer}
                onClick={() => runInstantCheck(currentItem.id, selectedKeys, answers)}
              >
                {checkingAnswer ? 'Тексерілуде...' : 'Жауапты тексеру'}
              </button>
            ) : isLast ? (
              <button
                type="button"
                className="eq-btn-primary"
                disabled={submitting || (isPracticeMode && !checkedState)}
                onClick={() => handleSubmit()}
              >
                {submitting ? 'Тексерілуде...' : 'Тестті аяқтау'}
              </button>
            ) : (
              <button
                type="button"
                className="eq-btn-primary"
                disabled={isPracticeMode && !checkedState && selectedKeys.length === 0}
                onClick={() => goNextOrFinish()}
              >
                {isPracticeMode && checkedState ? 'Келесі сұрақ →' : 'Келесі →'}
              </button>
            )}
          </div>
        </div>

        <div className="eq-dots-nav">
          {session.items.map((item, idx) => {
            const isDone = (answers[item.id] || []).length > 0;
            const isCurrent = idx === currentIdx;
            return (
              <button
                key={item.id}
                type="button"
                className={`eq-dot ${isCurrent ? 'current' : ''} ${isDone && !isCurrent ? 'done' : ''}`}
                onClick={() => {
                  clearAutoAdvanceTimer();
                  setCurrentIdx(idx);
                }}
              >
                {idx + 1}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};

export default Quiz;
