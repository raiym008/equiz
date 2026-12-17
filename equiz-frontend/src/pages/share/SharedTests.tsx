import React, { useState, useEffect, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import type {
  DeckOut,
  DeckSummary,
  QuizAttemptOut,
  QuizAttemptStatus,
  ScoringMode,
  StudyItemDraft,
} from '../../types';
import Layout from '../../components/Layout';
import { testService } from '../../services/test.service';
import { resultService } from '../../services/result.service';

function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('kk-KZ', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatDuration(seconds: number | null): string {
  if (seconds === null || seconds === undefined) return '—';
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  if (mins === 0) return `${secs} сек`;
  return `${mins} мин ${secs} сек`;
}

function getStatusLabel(status: QuizAttemptStatus): string {
  switch (status) {
    case 'completed':
      return 'Аяқталды';
    case 'in_progress':
      return 'Тапсырылуда…';
    case 'abandoned':
      return 'Үзілді';
    case 'expired':
      return 'Уақыты бітті';
    case 'stopped':
      return 'Тоқтатылды';
    default:
      return status;
  }
}

const SharedTests: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const [decks, setDecks] = useState<DeckSummary[]>([]);
  const [selectedDeckId, setSelectedDeckId] = useState<string>('');
  const [selectedDeckDetail, setSelectedDeckDetail] = useState<DeckOut | null>(null);
  const [attempts, setAttempts] = useState<QuizAttemptOut[]>([]);
  const [nameFilter, setNameFilter] = useState<string>('');
  const [loadingResults, setLoadingResults] = useState<boolean>(false);
  const [savingSettings, setSavingSettings] = useState<boolean>(false);
  const [stoppingId, setStoppingId] = useState<string | null>(null);
  const [copied, setCopied] = useState<boolean>(false);
  const [inspectAttempt, setInspectAttempt] = useState<QuizAttemptOut | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    testService
      .listDecks(controller.signal)
      .then((data) => {
        const mcqDecks = data.filter((d) => d.mcq_count > 0);
        setDecks(mcqDecks);
        const queryDeckId = searchParams.get('deck');
        if (queryDeckId && mcqDecks.some((d) => d.id === queryDeckId)) {
          setSelectedDeckId(queryDeckId);
        } else if (mcqDecks.length > 0) {
          setSelectedDeckId(mcqDecks[0].id);
        }
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
      });
    return () => controller.abort();
  }, [searchParams]);

  const loadDeckData = useCallback(async (deckId: string) => {
    if (!deckId) return;
    setLoadingResults(true);
    try {
      const [resultsData, fullDeck] = await Promise.all([
        resultService.getDeckResults(deckId),
        testService.getDeck(deckId),
      ]);
      setAttempts(resultsData);
      setSelectedDeckDetail(fullDeck);
    } catch {
      // ignore error
    } finally {
      setLoadingResults(false);
    }
  }, []);

  useEffect(() => {
    if (selectedDeckId) {
      loadDeckData(selectedDeckId);
    }
  }, [selectedDeckId, loadDeckData]);

  const currentDeck = decks.find((d) => d.id === selectedDeckId) || null;
  const shareUrl = currentDeck
    ? `${window.location.origin}/q/${currentDeck.share_code}`
    : '';

  const handleCopy = async () => {
    if (!shareUrl) return;
    await navigator.clipboard.writeText(shareUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const persistDeckUpdates = async (updates: {
    is_active?: boolean;
    instant_feedback?: boolean;
    scoring_mode?: ScoringMode;
  }) => {
    if (!currentDeck || savingSettings) return;
    setSavingSettings(true);
    try {
      const fullDeck = selectedDeckDetail?.id === currentDeck.id
        ? selectedDeckDetail
        : await testService.getDeck(currentDeck.id);

      const nextIsActive = updates.is_active ?? currentDeck.is_active;
      const nextSettings = {
        time_limit_sec: fullDeck.settings?.time_limit_sec ?? null,
        instant_feedback:
          updates.instant_feedback ?? (fullDeck.settings?.instant_feedback ?? true),
        scoring_mode:
          updates.scoring_mode ?? (fullDeck.settings?.scoring_mode ?? 'strict'),
      };

      const saved = await testService.updateDeck(currentDeck.id, {
        title: fullDeck.title,
        description: fullDeck.description,
        is_active: nextIsActive,
        settings: nextSettings,
        items: fullDeck.items.map((i: StudyItemDraft) => ({
          item_type: i.item_type,
          points: i.points,
          payload: i.payload,
        })) as StudyItemDraft[],
      });

      setSelectedDeckDetail(saved);
      setDecks((prev) =>
        prev.map((d) =>
          d.id === currentDeck.id ? { ...d, is_active: nextIsActive } : d
        )
      );
    } catch {
      // ignore error
    } finally {
      setSavingSettings(false);
    }
  };

  const handleStopAttempt = async (attemptId: string) => {
    if (stoppingId || !selectedDeckId) return;
    setStoppingId(attemptId);
    try {
      await resultService.stopAttempt(attemptId);
      const refreshed = await resultService.getDeckResults(selectedDeckId);
      setAttempts(refreshed);
    } catch {
      // ignore error
    } finally {
      setStoppingId(null);
    }
  };

  const filteredAttempts = attempts.filter(
    (a) =>
      a.participant_name.toLowerCase().includes(nameFilter.trim().toLowerCase()) ||
      a.attempt_id.toLowerCase().includes(nameFilter.trim().toLowerCase())
  );

  const completedAttempts = attempts.filter((a) => a.status === 'completed');
  const activeAttemptsCount = attempts.filter((a) => a.status === 'in_progress').length;
  const avgPercent =
    completedAttempts.length > 0
      ? Math.round(
          completedAttempts.reduce(
            (acc, a) => acc + ((a.score || 0) / (a.max_score || 1)) * 100,
            0
          ) / completedAttempts.length
        )
      : 0;

  const isPractice = selectedDeckDetail?.settings?.instant_feedback ?? true;
  const currentScoringMode: ScoringMode =
    selectedDeckDetail?.settings?.scoring_mode === 'partial' ? 'partial' : 'strict';

  return (
    <Layout>
      <style>{`
        .st-header {
          display: flex;
          justify-content: space-between;
          align-items: flex-start;
          gap: 16px;
          margin-bottom: 24px;
          flex-wrap: wrap;
        }
        .st-title {
          margin: 0 0 6px 0;
          font-size: 1.7rem;
          font-weight: 800;
          color: #0f172a;
        }
        .st-sub {
          margin: 0;
          color: #64748b;
          font-size: 0.94rem;
        }
        .st-refresh-btn {
          background: #ffffff;
          border: 1px solid #e2e8f0;
          color: #0f172a;
          padding: 9px 16px;
          border-radius: 10px;
          font-size: 0.88rem;
          font-weight: 600;
          cursor: pointer;
          transition: all var(--eq-transition, 180ms ease);
        }
        .st-refresh-btn:hover { background: #f8fafc; border-color: #cbd5e1; }
        .st-control-card {
          background: #ffffff;
          border: 1px solid #e2e8f0;
          border-radius: 16px;
          padding: 20px;
          margin-bottom: 24px;
          display: flex;
          flex-direction: column;
          gap: 18px;
        }
        .st-control-top {
          display: grid;
          grid-template-columns: 1fr 1.4fr;
          gap: 20px;
          align-items: end;
        }
        .st-settings-bar {
          display: flex;
          flex-wrap: wrap;
          gap: 18px;
          padding-top: 16px;
          border-top: 1px solid #f1f5f9;
          align-items: center;
        }
        .st-mode-group {
          display: flex;
          align-items: center;
          gap: 8px;
          flex-wrap: wrap;
        }
        .st-mode-label {
          font-size: 0.8rem;
          font-weight: 700;
          color: #475569;
        }
        .st-pill-switch {
          display: inline-flex;
          background: #f1f5f9;
          padding: 3px;
          border-radius: 10px;
          gap: 3px;
        }
        .st-pill-opt {
          border: none;
          background: transparent;
          color: #475569;
          font-size: 0.8rem;
          font-weight: 600;
          padding: 6px 12px;
          border-radius: 8px;
          cursor: pointer;
          transition: all var(--eq-transition, 180ms ease);
        }
        .st-pill-opt.active {
          background: #ffffff;
          color: var(--color-primary, #2563eb);
          font-weight: 700;
          box-shadow: 0 1px 3px rgba(15, 23, 42, 0.08);
        }
        .st-pill-opt:disabled { opacity: 0.6; cursor: not-allowed; }
        .st-label {
          display: block;
          font-size: 0.82rem;
          font-weight: 700;
          color: #475569;
          margin-bottom: 8px;
          text-transform: uppercase;
          letter-spacing: 0.03em;
        }
        .st-select {
          width: 100%;
          padding: 11px 14px;
          border-radius: 10px;
          border: 1px solid #cbd5e1;
          font-size: 0.95rem;
          font-weight: 600;
          color: #0f172a;
          background: #ffffff;
          outline: none;
        }
        .st-select:focus { border-color: var(--color-primary, #2563eb); }
        .st-link-row {
          display: flex;
          gap: 8px;
          align-items: center;
          flex-wrap: wrap;
        }
        .st-url-input {
          flex: 1;
          min-width: 200px;
          padding: 10px 12px;
          border-radius: 10px;
          border: 1px solid #cbd5e1;
          background: #f8fafc;
          font-family: monospace;
          font-size: 0.88rem;
          color: #0f172a;
        }
        .st-btn-primary {
          padding: 10px 16px;
          border-radius: 10px;
          border: none;
          background: var(--color-primary, #2563eb);
          color: #ffffff;
          font-size: 0.88rem;
          font-weight: 600;
          cursor: pointer;
          white-space: nowrap;
        }
        .st-btn-primary.copied { background: var(--color-correct, #16a34a); }
        .st-btn-status {
          padding: 10px 14px;
          border-radius: 10px;
          font-size: 0.86rem;
          font-weight: 600;
          cursor: pointer;
          border: 1px solid;
          white-space: nowrap;
        }
        .st-btn-status.open {
          background: var(--color-correct-bg, #dcfce7);
          color: var(--color-correct, #16a34a);
          border-color: var(--color-correct-border, #86efac);
        }
        .st-btn-status.closed {
          background: var(--color-wrong-bg, #fee2e2);
          color: var(--color-wrong, #dc2626);
          border-color: var(--color-wrong-border, #fca5a5);
        }
        .st-stats-row {
          display: grid;
          grid-template-columns: repeat(4, 1fr);
          gap: 14px;
          margin-bottom: 24px;
        }
        .st-stat-box {
          background: #ffffff;
          border: 1px solid #e2e8f0;
          border-radius: 14px;
          padding: 16px 20px;
        }
        .st-stat-val {
          font-size: 1.55rem;
          font-weight: 800;
          color: #0f172a;
          margin-bottom: 2px;
        }
        .st-stat-lbl {
          font-size: 0.84rem;
          color: #64748b;
          font-weight: 500;
        }
        .attempt-id-badge {
          display: inline-block;
          font-family: monospace;
          font-size: 0.76rem;
          background: #f1f5f9;
          color: #475569;
          padding: 2px 7px;
          border-radius: 6px;
          margin-top: 3px;
        }
        .status-badge-late {
          display: inline-block;
          padding: 3px 8px;
          border-radius: 999px;
          font-size: 0.74rem;
          font-weight: 700;
          background: var(--color-wrong-bg, #fee2e2);
          color: var(--color-wrong, #dc2626);
          margin-left: 6px;
        }
        .st-row-actions {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          justify-content: flex-end;
        }
        .btn-inspect {
          background: var(--color-primary-soft, #eff6ff);
          color: var(--color-primary, #2563eb);
          border: 1px solid var(--color-primary-bg, #dbeafe);
          padding: 7px 13px;
          border-radius: 8px;
          font-size: 0.83rem;
          font-weight: 600;
          cursor: pointer;
        }
        .btn-inspect:hover { background: var(--color-primary-bg, #dbeafe); }
        .btn-stop {
          background: var(--color-wrong-bg, #fee2e2);
          color: var(--color-wrong, #dc2626);
          border: 1px solid var(--color-wrong-border, #fca5a5);
          padding: 7px 13px;
          border-radius: 8px;
          font-size: 0.83rem;
          font-weight: 700;
          cursor: pointer;
        }
        .btn-stop:hover:not(:disabled) { background: #fecaca; }
        .btn-stop:disabled { opacity: 0.6; cursor: not-allowed; }
        .inspect-modal {
          background: #ffffff;
          border-radius: 16px;
          padding: 24px;
          max-width: 680px;
          width: 100%;
          max-height: 86vh;
          overflow-y: auto;
          border: 1px solid #e2e8f0;
          box-shadow: 0 20px 40px rgba(15, 23, 42, 0.2);
        }
        .q-review-card {
          border: 1px solid #e2e8f0;
          border-radius: 12px;
          padding: 14px 16px;
          margin-bottom: 12px;
          background: #f8fafc;
        }
        .q-review-card.correct { border-left: 4px solid var(--color-correct, #16a34a); }
        .q-review-card.partial { border-left: 4px solid var(--color-partial, #d97706); }
        .q-review-card.wrong { border-left: 4px solid var(--color-wrong, #dc2626); }
        .opt-line {
          padding: 8px 11px;
          border-radius: 8px;
          font-size: 0.88rem;
          margin-top: 6px;
          background: #ffffff;
          border: 1px solid #e2e8f0;
          display: flex;
          justify-content: space-between;
          align-items: center;
          gap: 8px;
        }
        .opt-line.is-picked-correct {
          background: var(--color-correct-bg, #dcfce7);
          border-color: var(--color-correct-border, #86efac);
          color: var(--color-correct-text, #14532d);
          font-weight: 600;
        }
        .opt-line.is-missed-correct {
          background: var(--color-partial-bg, #fef3c7);
          border-color: var(--color-partial-border, #fcd34d);
          color: var(--color-partial-text, #78350f);
          font-weight: 600;
        }
        .opt-line.is-wrong-pick {
          background: var(--color-wrong-bg, #fee2e2);
          border-color: var(--color-wrong-border, #fca5a5);
          color: var(--color-wrong-text, #7f1d1d);
          font-weight: 600;
        }
        @media (max-width: 820px) {
          .st-control-top { grid-template-columns: 1fr; }
          .st-stats-row { grid-template-columns: repeat(2, 1fr); }
        }
      `}</style>

      <div className="st-header">
        <div>
          <h2 className="st-title">Онлайн тестілеу және қатысушылар</h2>
          <p className="st-sub">
            Арнайы сілтеме арқылы кірген қатысушылардың нәтижелерін нақты уақытта бақылаңыз
          </p>
        </div>

        {selectedDeckId && (
          <button
            type="button"
            className="st-refresh-btn"
            onClick={() => loadDeckData(selectedDeckId)}
          >
            ↻ Жаңарту
          </button>
        )}
      </div>

      {decks.length === 0 ? (
        <div className="empty-box">
          Әзірге тест сұрақтары бар материал жоқ. Алдымен «Менің материалдарым» бөлімінен тест жүктеңіз.
        </div>
      ) : (
        <>
          <div className="st-control-card">
            <div className="st-control-top">
              <div>
                <label className="st-label">Тест материалын таңдаңыз</label>
                <select
                  className="st-select"
                  value={selectedDeckId}
                  onChange={(e) => {
                    setSelectedDeckId(e.target.value);
                    setSearchParams({ deck: e.target.value });
                  }}
                >
                  {decks.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.title} ({d.mcq_count} сұрақ)
                    </option>
                  ))}
                </select>
              </div>

              {currentDeck && (
                <div>
                  <label className="st-label">Қатысушыларға арналған сілтеме</label>
                  <div className="st-link-row">
                    <input
                      type="text"
                      readOnly
                      className="st-url-input"
                      value={shareUrl}
                      onFocus={(e) => e.target.select()}
                    />
                    <button
                      type="button"
                      className={`st-btn-primary ${copied ? 'copied' : ''}`}
                      onClick={handleCopy}
                    >
                      {copied ? 'Көшірілді ✓' : 'Сілтемені көшіру'}
                    </button>
                    <button
                      type="button"
                      disabled={savingSettings}
                      className={`st-btn-status ${currentDeck.is_active ? 'open' : 'closed'}`}
                      onClick={() =>
                        persistDeckUpdates({ is_active: !currentDeck.is_active })
                      }
                      title="Сілтемені ашу немесе жабу"
                    >
                      {currentDeck.is_active ? '● Қабылдау ашық' : '○ Жабық'}
                    </button>
                  </div>
                </div>
              )}
            </div>

            {currentDeck && selectedDeckDetail && (
              <div className="st-settings-bar">
                <div className="st-mode-group">
                  <span className="st-mode-label">Режим:</span>
                  <div className="st-pill-switch">
                    <button
                      type="button"
                      disabled={savingSettings}
                      className={`st-pill-opt ${!isPractice ? 'active' : ''}`}
                      onClick={() => persistDeckUpdates({ instant_feedback: false })}
                    >
                      Емтихан (соңында тексеру)
                    </button>
                    <button
                      type="button"
                      disabled={savingSettings}
                      className={`st-pill-opt ${isPractice ? 'active' : ''}`}
                      onClick={() => persistDeckUpdates({ instant_feedback: true })}
                    >
                      Жаттығу (бірден тексеру)
                    </button>
                  </div>
                </div>

                <div className="st-mode-group">
                  <span className="st-mode-label">Бағалау:</span>
                  <div className="st-pill-switch">
                    <button
                      type="button"
                      disabled={savingSettings}
                      className={`st-pill-opt ${currentScoringMode === 'strict' ? 'active' : ''}`}
                      onClick={() => persistDeckUpdates({ scoring_mode: 'strict' })}
                    >
                      Қатаң
                    </button>
                    <button
                      type="button"
                      disabled={savingSettings}
                      className={`st-pill-opt ${currentScoringMode === 'partial' ? 'active' : ''}`}
                      onClick={() => persistDeckUpdates({ scoring_mode: 'partial' })}
                    >
                      Ішінара балл
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="st-stats-row">
            <div className="st-stat-box">
              <div className="st-stat-val">{attempts.length}</div>
              <div className="st-stat-lbl">Барлық әрекет</div>
            </div>
            <div className="st-stat-box">
              <div className="st-stat-val" style={{ color: 'var(--color-primary, #2563eb)' }}>
                {activeAttemptsCount}
              </div>
              <div className="st-stat-lbl">Тапсырылуда</div>
            </div>
            <div className="st-stat-box">
              <div className="st-stat-val" style={{ color: 'var(--color-correct, #16a34a)' }}>
                {completedAttempts.length}
              </div>
              <div className="st-stat-lbl">Аяқтағандар</div>
            </div>
            <div className="st-stat-box">
              <div className="st-stat-val">{avgPercent}%</div>
              <div className="st-stat-lbl">Орташа нәтиже</div>
            </div>
          </div>

          <section className="panel-box">
            <div className="panel-header">
              <div className="panel-title-wrap">
                <h3 className="panel-title">Қатысушылар тізімі</h3>
              </div>

              <div className="search-wrap">
                <input
                  type="text"
                  className="search-input"
                  placeholder="Аты немесе attempt_id бойынша..."
                  value={nameFilter}
                  onChange={(e) => setNameFilter(e.target.value)}
                />
              </div>
            </div>

            {loadingResults ? (
              <div className="empty-box">Нәтижелер жүктелуде...</div>
            ) : filteredAttempts.length === 0 ? (
              <div className="empty-box">
                Бұл тестке әлі ешкім қатыспаған. Жоғарыдағы сілтемені қатысушыларға жіберіңіз.
              </div>
            ) : (
              <div className="table-wrap">
                <table className="clean-table">
                  <thead>
                    <tr>
                      <th>Қатысушы / Attempt ID</th>
                      <th>Күйі</th>
                      <th>Басталған уақыты</th>
                      <th>Аяқталған уақыты</th>
                      <th>Ұпайы</th>
                      <th style={{ textAlign: 'right' }}>Әрекет</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredAttempts.map((att) => (
                      <tr key={att.attempt_id}>
                        <td>
                          <div style={{ fontWeight: 700, color: '#0f172a' }}>
                            {att.participant_name}
                          </div>
                          <span className="attempt-id-badge" title={att.attempt_id}>
                            ID: {att.attempt_id.slice(0, 8)}...
                          </span>
                        </td>
                        <td>
                          <span className={`eq-attempt-badge is-${att.status}`}>
                            {att.status === 'in_progress' && <span className="eq-pulse-dot" />}
                            {getStatusLabel(att.status)}
                          </span>
                          {att.is_late && (
                            <span className="status-badge-late">Уақыттан кеш</span>
                          )}
                        </td>
                        <td className="date-text">{formatDateTime(att.started_at)}</td>
                        <td>
                          <div className="date-text">{formatDateTime(att.finished_at)}</div>
                          {att.duration_seconds !== null && (
                            <div style={{ fontSize: '0.78rem', color: '#64748b' }}>
                              Ұзақтығы: {formatDuration(att.duration_seconds)}
                            </div>
                          )}
                        </td>
                        <td>
                          {att.status === 'completed' ? (
                            <strong style={{ color: '#0f172a', fontSize: '0.96rem' }}>
                              {att.score} / {att.max_score}
                            </strong>
                          ) : (
                            <span style={{ color: '#94a3b8' }}>—</span>
                          )}
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          <div className="st-row-actions">
                            {att.status === 'in_progress' && (
                              <button
                                type="button"
                                className="btn-stop"
                                disabled={stoppingId === att.attempt_id}
                                onClick={() => handleStopAttempt(att.attempt_id)}
                              >
                                {stoppingId === att.attempt_id ? 'Тоқтатылуда...' : 'Тоқтату'}
                              </button>
                            )}
                            {att.status === 'completed' && (
                              <button
                                type="button"
                                className="btn-inspect"
                                onClick={() => setInspectAttempt(att)}
                              >
                                Жауаптарды көру
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}

      {inspectAttempt && (
        <div className="modal-overlay" onClick={() => setInspectAttempt(null)}>
          <div className="inspect-modal" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 16 }}>
              <div>
                <h3 style={{ margin: '0 0 4px 0', color: '#0f172a' }}>
                  Қатысушы: {inspectAttempt.participant_name}
                </h3>
                <div style={{ fontSize: '0.82rem', color: '#64748b', fontFamily: 'monospace' }}>
                  attempt_id: {inspectAttempt.attempt_id}
                </div>
              </div>
              <button
                type="button"
                className="btn-no"
                onClick={() => setInspectAttempt(null)}
              >
                Жабу ✕
              </button>
            </div>

            <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', padding: '12px 14px', background: '#f8fafc', borderRadius: 10, marginBottom: 18, fontSize: '0.86rem', color: '#334155' }}>
              <span><strong>Ұпай:</strong> {inspectAttempt.score} / {inspectAttempt.max_score}</span>
              <span><strong>Басталды:</strong> {formatDateTime(inspectAttempt.started_at)}</span>
              <span><strong>Аяқталды:</strong> {formatDateTime(inspectAttempt.finished_at)}</span>
            </div>

            {inspectAttempt.details.map((q, idx) => (
              <div
                key={q.item_id}
                className={`q-review-card ${
                  q.is_correct ? 'correct' : q.is_partial ? 'partial' : 'wrong'
                }`}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, fontWeight: 700, color: '#0f172a', marginBottom: 6 }}>
                  <span>{idx + 1}. {q.question}</span>
                  <span style={{ fontSize: '0.8rem', whiteSpace: 'nowrap', color: '#475569' }}>
                    {q.points_earned}/{q.max_points} ұпай
                  </span>
                </div>
                {Object.entries(q.options).map(([key, text]) => {
                  const isRight = q.correct_keys.includes(key);
                  const isPicked = q.selected_keys.includes(key);
                  let cls = 'opt-line';
                  if (isPicked && isRight) cls += ' is-picked-correct';
                  else if (!isPicked && isRight) cls += ' is-missed-correct';
                  else if (isPicked && !isRight) cls += ' is-wrong-pick';

                  return (
                    <div key={key} className={cls}>
                      <span>
                        <strong>{key})</strong> {text}
                      </span>
                      {isPicked && isRight && <span>✓ Таңдалды</span>}
                      {!isPicked && isRight && <span>Дұрыс нұсқа</span>}
                      {isPicked && !isRight && <span>✕ Қате таңдау</span>}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      )}
    </Layout>
  );
};

export default SharedTests;
