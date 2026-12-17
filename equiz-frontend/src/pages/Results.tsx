import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import type { QuizAttemptOut, QuizAttemptStatus } from '../types';
import Layout from '../components/Layout';
import { resultService } from '../services/result.service';

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('kk-KZ', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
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

const Results: React.FC = () => {
  const navigate = useNavigate();
  const [results, setResults] = useState<QuizAttemptOut[]>([]);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedResultId, setSelectedResultId] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [stoppingId, setStoppingId] = useState<string | null>(null);

  const loadResults = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    try {
      const data = await resultService.listResults(signal);
      setResults(data);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    loadResults(controller.signal);
    return () => controller.abort();
  }, [loadResults]);

  useEffect(() => {
    const handleClickOutside = () => setSelectedResultId(null);
    document.addEventListener('click', handleClickOutside);
    return () => document.removeEventListener('click', handleClickOutside);
  }, []);

  const handleStopAttempt = async (e: React.MouseEvent, attemptId: string) => {
    e.stopPropagation();
    if (stoppingId) return;
    setStoppingId(attemptId);
    try {
      await resultService.stopAttempt(attemptId);
      await loadResults();
    } catch {
      // ignore error
    } finally {
      setStoppingId(null);
    }
  };

  const q = searchQuery.trim().toLowerCase();
  const filteredResults = results.filter(
    (r) =>
      r.deck_title.toLowerCase().includes(q) ||
      (r.participant_name || '').toLowerCase().includes(q)
  );

  const totalAttempts = results.length;
  const activeCount = results.filter((r) => r.status === 'in_progress').length;
  const completedResults = results.filter((r) => r.status === 'completed');
  const averagePercent =
    completedResults.length > 0
      ? Math.round(
          completedResults.reduce((acc, r) => {
            const score = r.score ?? 0;
            const maxScore = r.max_score ?? 0;
            return acc + (maxScore > 0 ? (score / maxScore) * 100 : 0);
          }, 0) / completedResults.length
        )
      : 0;

  return (
    <Layout>
      <style>{`
        .results-header-row {
          display: flex;
          justify-content: space-between;
          align-items: flex-start;
          gap: 16px;
          flex-wrap: wrap;
          margin-bottom: 24px;
        }
        .page-heading {
          margin: 0 0 6px 0;
          font-size: 1.75rem;
          font-weight: 800;
          color: #0f172a;
          letter-spacing: -0.02em;
        }
        .page-sub {
          margin: 0;
          font-size: 0.95rem;
          color: #64748b;
        }
        .btn-refresh-results {
          background: #ffffff;
          border: 1px solid #e2e8f0;
          color: #1e293b;
          padding: 9px 16px;
          border-radius: 10px;
          font-size: 0.88rem;
          font-weight: 600;
          cursor: pointer;
          transition: all var(--eq-transition, 180ms ease);
        }
        .btn-refresh-results:hover {
          background: var(--color-neutral-bg, #f8fafc);
          border-color: #cbd5e1;
        }
        .stats-grid {
          display: grid;
          grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
          gap: 16px;
          margin-bottom: 24px;
        }
        .stat-card {
          background: #ffffff;
          border: 1px solid #e8eef5;
          border-radius: 14px;
          padding: 18px 20px;
          box-shadow: 0 2px 12px rgba(15, 23, 42, 0.02);
        }
        .stat-label {
          font-size: 0.84rem;
          font-weight: 600;
          color: #64748b;
          margin-bottom: 6px;
        }
        .stat-value {
          font-size: 1.65rem;
          font-weight: 800;
          color: #0f172a;
        }
        .result-clickable { cursor: pointer; user-select: none; }
        .clean-table tbody tr.result-clickable.selected { background: #e8f1ff; }
        .participant-sub {
          font-size: 0.8rem;
          color: #64748b;
          font-weight: 500;
          margin-top: 2px;
        }
        .progress-cell { display: flex; align-items: center; gap: 12px; min-width: 185px; }
        .progress-percent { font-weight: 700; font-size: 0.9rem; color: #0f172a; min-width: 56px; flex-shrink: 0; }
        .progress-track { flex: 1; height: 8px; background: #e2e8f0; border-radius: 999px; overflow: hidden; }
        .progress-fill {
          height: 100%;
          background: var(--color-primary, #2563eb);
          border-radius: 999px;
          transition: width 220ms ease;
        }
        .row-actions {
          display: inline-flex;
          align-items: center;
          justify-content: flex-end;
          gap: 8px;
        }
        .btn-detail {
          background: var(--color-primary-soft, #eff6ff);
          color: var(--color-primary, #2563eb);
          border: 1px solid var(--color-primary-bg, #dbeafe);
          padding: 7px 14px;
          border-radius: 8px;
          font-size: 0.83rem;
          font-weight: 600;
          cursor: pointer;
          white-space: nowrap;
          transition: all var(--eq-transition, 180ms ease);
        }
        .btn-detail:hover { background: var(--color-primary-bg, #dbeafe); }
        .btn-stop-attempt {
          background: var(--color-wrong-bg, #fee2e2);
          color: var(--color-wrong, #dc2626);
          border: 1px solid var(--color-wrong-border, #fca5a5);
          padding: 7px 13px;
          border-radius: 8px;
          font-size: 0.83rem;
          font-weight: 700;
          cursor: pointer;
          white-space: nowrap;
          transition: all var(--eq-transition, 180ms ease);
        }
        .btn-stop-attempt:hover:not(:disabled) {
          background: #fecaca;
        }
        .btn-stop-attempt:disabled {
          opacity: 0.6;
          cursor: not-allowed;
        }
        .late-tag {
          display: inline-block;
          margin-left: 6px;
          padding: 3px 8px;
          border-radius: 999px;
          font-size: 0.73rem;
          font-weight: 700;
          background: var(--color-wrong-bg, #fee2e2);
          color: var(--color-wrong, #dc2626);
        }
      `}</style>

      <div className="results-header-row">
        <div>
          <h2 className="page-heading">Нәтижелер</h2>
          <p className="page-sub">Тапсырылған және белсенді тест сессияларының тарихы</p>
        </div>
        <button
          type="button"
          className="btn-refresh-results"
          onClick={() => loadResults()}
        >
          ↻ Жаңарту
        </button>
      </div>

      {results.length > 0 && (
        <div className="stats-grid">
          <div className="stat-card">
            <div className="stat-label">Барлық талпыныстар</div>
            <div className="stat-value">{totalAttempts}</div>
          </div>
          <div className="stat-card">
            <div className="stat-label">Қазір тапсырылуда</div>
            <div className="stat-value" style={{ color: 'var(--color-primary, #2563eb)' }}>
              {activeCount}
            </div>
          </div>
          <div className="stat-card">
            <div className="stat-label">Орташа көрсеткіш</div>
            <div className="stat-value" style={{ color: 'var(--color-correct, #16a34a)' }}>
              {averagePercent}%
            </div>
          </div>
        </div>
      )}

      <section className="panel-box">
        <div className="panel-header">
          <div className="panel-title-wrap">
            <svg className="panel-icon" viewBox="0 0 24 24" fill="currentColor">
              <path d="M4 13a1 1 0 011-1h2a1 1 0 011 1v7a1 1 0 01-1 1H5a1 1 0 01-1-1v-7zm6-5a1 1 0 011-1h2a1 1 0 011 1v12a1 1 0 01-1 1h-2a1 1 0 01-1-1V8zm6-4a1 1 0 011-1h2a1 1 0 011 1v16a1 1 0 01-1 1h-2a1 1 0 01-1-1V4z" />
            </svg>
            <h3 className="panel-title">Тест нәтижелері</h3>
          </div>

          <div className="search-wrap">
            <svg className="search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="11" cy="11" r="7" />
              <path d="M20 20l-3.5-3.5" strokeLinecap="round" />
            </svg>
            <input
              type="text"
              className="search-input"
              placeholder="Тест немесе қатысушы аты..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
        </div>

        {loading ? (
          <div className="empty-box">Жүктелуде...</div>
        ) : results.length === 0 ? (
          <div className="empty-box">Әзірге тапсырылған тест нәтижелері жоқ.</div>
        ) : filteredResults.length === 0 ? (
          <div className="empty-box">«{searchQuery}» бойынша нәтиже табылмады.</div>
        ) : (
          <div className="table-wrap">
            <table className="clean-table">
              <thead>
                <tr>
                  <th>Тест / Қатысушы</th>
                  <th>Күйі</th>
                  <th>Басталған уақыты</th>
                  <th>Нәтиже</th>
                  <th style={{ textAlign: 'right' }}>Әрекет</th>
                </tr>
              </thead>
              <tbody>
                {filteredResults.map((res) => {
                  const resId = res.attempt_id || res.id || '';
                  const score = res.score ?? 0;
                  const maxScore = res.max_score ?? 0;
                  const percent =
                    maxScore > 0 ? Math.round((score / maxScore) * 100) : 0;
                  const isSelected = selectedResultId === resId;
                  const isCompleted = res.status === 'completed';
                  const isInProgress = res.status === 'in_progress';

                  return (
                    <tr
                      key={resId}
                      className={`result-clickable ${isSelected ? 'selected' : ''}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedResultId(resId);
                      }}
                      onDoubleClick={() => {
                        if (isCompleted) navigate(`/result/${resId}`);
                      }}
                    >
                      <td>
                        <div style={{ fontWeight: 600, color: '#0f172a' }}>
                          {res.deck_title}
                        </div>
                        <div className="participant-sub">
                          {res.participant_name || 'Қатысушы'}
                        </div>
                      </td>
                      <td>
                        <span className={`eq-attempt-badge is-${res.status}`}>
                          {isInProgress && <span className="eq-pulse-dot" />}
                          {getStatusLabel(res.status)}
                        </span>
                        {res.is_late && <span className="late-tag">Кеш</span>}
                      </td>
                      <td>
                        <span className="date-text">
                          {formatDateTime(res.started_at || res.created_at)}
                        </span>
                      </td>
                      <td>
                        {isCompleted ? (
                          <div className="progress-cell">
                            <span className="progress-percent">
                              {score}/{maxScore}
                            </span>
                            <div className="progress-track">
                              <div className="progress-fill" style={{ width: `${percent}%` }} />
                            </div>
                          </div>
                        ) : (
                          <span style={{ color: '#94a3b8', fontWeight: 600 }}>—</span>
                        )}
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <div className="row-actions">
                          {isInProgress && (
                            <button
                              type="button"
                              className="btn-stop-attempt"
                              disabled={stoppingId === resId}
                              onClick={(e) => handleStopAttempt(e, resId)}
                            >
                              {stoppingId === resId ? 'Тоқтатылуда...' : 'Тоқтату'}
                            </button>
                          )}
                          {isCompleted && (
                            <button
                              type="button"
                              className="btn-detail"
                              onClick={(e) => {
                                e.stopPropagation();
                                navigate(`/result/${resId}`);
                              }}
                            >
                              Қарау
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </Layout>
  );
};

export default Results;
