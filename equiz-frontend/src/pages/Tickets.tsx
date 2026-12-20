import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { resolveAssetUrl } from '../config/env';
import { testService } from '../services/test.service';
import { ticketService } from '../services/ticket.service';
import type { TicketItem } from '../types';

function pickRandomIndex(length: number): number {
  if (length <= 1) return 0;
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const arr = new Uint32Array(1);
    crypto.getRandomValues(arr);
    return arr[0] % length;
  }
  return Math.floor(Math.random() * length);
}

function readUsedIds(storageKey: string): string[] {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function writeUsedIds(storageKey: string, ids: string[]): void {
  try {
    localStorage.setItem(storageKey, JSON.stringify(ids));
  } catch {
    // localStorage қолжетімсіз болса елемеу
  }
}

const Tickets: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();

  const [tickets, setTickets] = useState<TicketItem[]>([]);
  const [deckTitle, setDeckTitle] = useState<string>('Билет жүйесі');
  const [usedIds, setUsedIds] = useState<string[]>([]);
  const [selectedTicket, setSelectedTicket] = useState<TicketItem | null>(null);
  const [previewTicket, setPreviewTicket] = useState<TicketItem | null>(null);
  const [isSpinning, setIsSpinning] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(Boolean(id));
  const [error, setError] = useState<string | null>(
    id ? null : 'Билет жинағының идентификаторы көрсетілмеген'
  );

  const spinTimersRef = useRef<number[]>([]);
  const storageKey = id ? `equiz_tickets_used_${id}` : '';

  const clearSpinTimers = () => {
    spinTimersRef.current.forEach((t) => window.clearTimeout(t));
    spinTimersRef.current = [];
  };

  useEffect(() => {
    return () => clearSpinTimers();
  }, []);

  useEffect(() => {
    if (!id) return;

    const controller = new AbortController();

    ticketService
      .getTickets(id, controller.signal)
      .then((data) => {
        setTickets(data);
        setSelectedTicket(null);
        setPreviewTicket(null);
        setIsSpinning(false);
        setError(null);
        const validSet = new Set(data.map((t) => t.id));
        const stored = readUsedIds(`equiz_tickets_used_${id}`).filter((uid) =>
          validSet.has(uid)
        );
        setUsedIds(stored);
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError(err instanceof Error ? err.message : 'Билеттерді жүктеу мүмкін болмады');
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });

    testService
      .listDecks(controller.signal)
      .then((decks) => {
        const match = decks.find((d) => d.id === id);
        if (match?.title) setDeckTitle(match.title);
      })
      .catch(() => {
        // Атауды алу сәтсіз болса әдепкі атау қалады
      });

    return () => {
      controller.abort();
      clearSpinTimers();
    };
  }, [id]);

  const ticketIndexMap = useMemo(() => {
    const map = new Map<string, number>();
    tickets.forEach((t, idx) => map.set(t.id, idx + 1));
    return map;
  }, [tickets]);

  const usedSet = useMemo(() => new Set(usedIds), [usedIds]);
  const remainingTickets = useMemo(
    () => tickets.filter((t) => !usedSet.has(t.id)),
    [tickets, usedSet]
  );

  const formatTicketLabel = (ticket: TicketItem): string => {
    const num = ticket.ticket_number ?? ticketIndexMap.get(ticket.id) ?? '?';
    return `Билет №${num}`;
  };

  const handleDraw = () => {
    if (isSpinning || remainingTickets.length === 0) return;

    clearSpinTimers();
    setIsSpinning(true);
    setSelectedTicket(null);

    const target = remainingTickets[pickRandomIndex(remainingTickets.length)];
    const pool = remainingTickets.length > 1 ? remainingTickets : tickets;

    if (remainingTickets.length === 1) {
      setPreviewTicket(target);
      const timer = window.setTimeout(() => {
        setIsSpinning(false);
        setPreviewTicket(null);
        setSelectedTicket(target);
        setUsedIds((prev) => {
          const next = prev.includes(target.id) ? prev : [...prev, target.id];
          if (storageKey) writeUsedIds(storageKey, next);
          return next;
        });
      }, 420);
      spinTimersRef.current.push(timer);
      return;
    }

    // Жылдам ауысып баяулайтын карточка анимациясы
    const delays = [55, 65, 75, 85, 95, 110, 125, 145, 170, 200, 240, 290];
    let elapsed = 0;

    delays.forEach((stepDelay, idx) => {
      elapsed += stepDelay;
      const timer = window.setTimeout(() => {
        const candidate = pool[pickRandomIndex(pool.length)];
        setPreviewTicket(candidate);

        if (idx === delays.length - 1) {
          const finishTimer = window.setTimeout(() => {
            setIsSpinning(false);
            setPreviewTicket(null);
            setSelectedTicket(target);
            setUsedIds((prev) => {
              const next = prev.includes(target.id) ? prev : [...prev, target.id];
              if (storageKey) writeUsedIds(storageKey, next);
              return next;
            });
          }, 220);
          spinTimersRef.current.push(finishTimer);
        }
      }, elapsed);
      spinTimersRef.current.push(timer);
    });
  };

  const handleReset = () => {
    clearSpinTimers();
    setIsSpinning(false);
    setPreviewTicket(null);
    setSelectedTicket(null);
    setUsedIds([]);
    if (storageKey) writeUsedIds(storageKey, []);
  };

  if (loading) {
    return (
      <div className="eq-tk-page">
        <div className="eq-tk-center">Билеттер жүктелуде...</div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="eq-tk-page">
        <div className="eq-tk-center">
          <p style={{ color: '#dc2626', marginBottom: 16 }}>{error}</p>
          <button
            type="button"
            className="eq-tk-btn-primary"
            onClick={() => navigate('/')}
          >
            Басты бетке оралу
          </button>
        </div>
      </div>
    );
  }

  const totalCount = tickets.length;
  const usedCount = usedIds.length;
  const remainingCount = remainingTickets.length;
  const progressPct = totalCount > 0 ? Math.round((usedCount / totalCount) * 100) : 0;

  return (
    <div className="eq-tk-page">
      <style>{`
        .eq-tk-page {
          min-height: 100vh;
          background: radial-gradient(circle at top, #eef2ff 0%, #f6f9fe 52%, #f8fafc 100%);
          color: #0f172a;
          font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
          padding: 24px 16px 72px;
          box-sizing: border-box;
        }
        .eq-tk-page *, .eq-tk-page *::before, .eq-tk-page *::after { box-sizing: border-box; }
        .eq-tk-shell { max-width: 820px; margin: 0 auto; }
        .eq-tk-topbar {
          display: flex;
          justify-content: space-between;
          align-items: center;
          gap: 12px;
          flex-wrap: wrap;
          margin-bottom: 18px;
        }
        .eq-tk-back {
          background: #ffffff;
          border: 1px solid #e2e8f0;
          border-radius: 999px;
          padding: 8px 16px;
          font-size: 0.88rem;
          font-weight: 600;
          cursor: pointer;
          color: #1e293b;
        }
        .eq-tk-back:hover { background: #f8fafc; }
        .eq-tk-counter {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          background: #ffffff;
          border: 1px solid #e2e8f0;
          padding: 7px 14px;
          border-radius: 999px;
          font-size: 0.86rem;
          font-weight: 700;
          color: #334155;
        }
        .eq-tk-counter strong { color: #7c3aed; }
        .eq-tk-header {
          text-align: center;
          margin-bottom: 18px;
        }
        .eq-tk-heading {
          margin: 0 0 6px;
          font-size: 1.65rem;
          font-weight: 800;
          color: #0f172a;
          letter-spacing: -0.02em;
        }
        .eq-tk-progress {
          width: 100%;
          height: 8px;
          background: #e2e8f0;
          border-radius: 999px;
          overflow: hidden;
          margin-bottom: 26px;
        }
        .eq-tk-progress-bar {
          height: 100%;
          background: linear-gradient(90deg, #7c3aed 0%, #2563eb 100%);
          transition: width 0.3s ease;
        }
        .eq-tk-stage {
          min-height: 330px;
          display: flex;
          align-items: center;
          justify-content: center;
          margin-bottom: 24px;
        }
        .eq-tk-deck-stack {
          position: relative;
          width: 100%;
          max-width: 580px;
          min-height: 290px;
          display: flex;
          align-items: center;
          justify-content: center;
        }
        .eq-tk-ghost {
          position: absolute;
          inset: 0;
          border-radius: 24px;
          background: #ffffff;
          border: 1px solid #e2e8f0;
          box-shadow: 0 10px 26px rgba(15, 23, 42, 0.05);
        }
        .eq-tk-ghost.g1 { transform: rotate(-2.4deg) translateY(4px); background: #f8fafc; }
        .eq-tk-ghost.g2 { transform: rotate(2deg) translateY(2px); background: #faf5ff; }
        .eq-tk-idle-card {
          position: relative;
          z-index: 2;
          width: 100%;
          min-height: 290px;
          background: #ffffff;
          border: 1.5px solid #ddd6fe;
          border-radius: 24px;
          padding: 36px 28px;
          text-align: center;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          box-shadow: 0 16px 36px rgba(124, 58, 237, 0.1);
        }
        .eq-tk-idle-badge {
          width: 68px;
          height: 68px;
          border-radius: 20px;
          background: linear-gradient(135deg, #7c3aed 0%, #2563eb 100%);
          color: #ffffff;
          font-size: 1.7rem;
          font-weight: 800;
          display: flex;
          align-items: center;
          justify-content: center;
          margin-bottom: 16px;
          box-shadow: 0 10px 22px rgba(124, 58, 237, 0.25);
        }
        .eq-tk-spin-card {
          width: 100%;
          max-width: 620px;
          min-height: 300px;
          background: linear-gradient(145deg, #ffffff 0%, #faf5ff 100%);
          border: 2px solid #8b5cf6;
          border-radius: 24px;
          padding: 36px 28px;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          text-align: center;
          box-shadow: 0 20px 44px rgba(124, 58, 237, 0.18);
          animation: eqTicketShuffle 0.14s ease-in-out infinite alternate;
        }
        @keyframes eqTicketShuffle {
          0% { transform: scale(0.985) rotate(-0.8deg); }
          100% { transform: scale(1.015) rotate(0.8deg); }
        }
        .eq-tk-focus-card {
          width: 100%;
          background: #ffffff;
          border: 2px solid #c4b5fd;
          border-radius: 24px;
          padding: 36px 34px;
          box-shadow: 0 20px 48px rgba(15, 23, 42, 0.09);
          animation: eqTicketReveal 0.36s cubic-bezier(0.22, 1, 0.36, 1);
        }
        @keyframes eqTicketReveal {
          0% { opacity: 0; transform: scale(0.92) translateY(10px); }
          100% { opacity: 1; transform: scale(1) translateY(0); }
        }
        .eq-tk-num-pill {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          padding: 7px 16px;
          border-radius: 999px;
          background: #f3e8ff;
          color: #6d28d9;
          font-size: 0.96rem;
          font-weight: 800;
          letter-spacing: 0.01em;
          margin-bottom: 20px;
        }
        .eq-tk-question {
          font-size: 1.48rem;
          font-weight: 700;
          line-height: 1.55;
          color: #0f172a;
          white-space: pre-wrap;
          word-break: break-word;
        }
        .eq-tk-img-wrap {
          margin-top: 22px;
          display: flex;
          justify-content: center;
        }
        .eq-tk-img {
          max-width: 100%;
          max-height: 360px;
          object-fit: contain;
          border-radius: 14px;
          border: 1px solid #e2e8f0;
          background: #f8fafc;
        }
        .eq-tk-controls {
          display: flex;
          justify-content: center;
          align-items: center;
          gap: 14px;
          flex-wrap: wrap;
        }
        .eq-tk-btn-primary {
          background: linear-gradient(135deg, #7c3aed 0%, #2563eb 100%);
          color: #ffffff;
          border: none;
          padding: 15px 34px;
          border-radius: 14px;
          font-size: 1.05rem;
          font-weight: 800;
          cursor: pointer;
          box-shadow: 0 10px 24px rgba(124, 58, 237, 0.25);
          transition: transform 0.14s ease, opacity 0.15s ease;
        }
        .eq-tk-btn-primary:hover:not(:disabled) { transform: translateY(-2px); }
        .eq-tk-btn-primary:disabled { opacity: 0.5; cursor: not-allowed; transform: none; }
        .eq-tk-btn-reset {
          background: #ffffff;
          color: #334155;
          border: 1.5px solid #cbd5e1;
          padding: 14px 22px;
          border-radius: 14px;
          font-size: 0.95rem;
          font-weight: 700;
          cursor: pointer;
          transition: all 0.14s ease;
        }
        .eq-tk-btn-reset:hover:not(:disabled) {
          background: #f8fafc;
          border-color: #94a3b8;
        }
        .eq-tk-btn-reset:disabled { opacity: 0.45; cursor: not-allowed; }
        .eq-tk-center { text-align: center; padding: 64px 16px; color: #64748b; }
        @media (max-width: 640px) {
          .eq-tk-focus-card { padding: 24px 20px; }
          .eq-tk-question { font-size: 1.2rem; }
        }
      `}</style>

      <div className="eq-tk-shell">
        <div className="eq-tk-topbar">
          <button type="button" className="eq-tk-back" onClick={() => navigate('/')}>
            ← Басты бетке
          </button>
          <div className="eq-tk-counter">
            <span>Қалғаны:</span>
            <strong>
              {remainingCount} / {totalCount}
            </strong>
          </div>
        </div>

        <div className="eq-tk-header">
          <h1 className="eq-tk-heading">{deckTitle}</h1>
        </div>

        <div className="eq-tk-progress" aria-label="Пайдаланылған билеттер">
          <div className="eq-tk-progress-bar" style={{ width: `${progressPct}%` }} />
        </div>

        <div className="eq-tk-stage">
          {totalCount === 0 ? (
            <div className="eq-tk-idle-card">
              <h2 style={{ margin: '0 0 8px' }}>Билеттер табылмады</h2>
              <p style={{ margin: 0, color: '#64748b' }}>
                Бұл жинақта билет сұрақтары жоқ.
              </p>
            </div>
          ) : isSpinning && previewTicket ? (
            <div className="eq-tk-spin-card" aria-live="polite">
              <span className="eq-tk-num-pill">{formatTicketLabel(previewTicket)}</span>
              <div
                style={{
                  fontSize: '1.15rem',
                  fontWeight: 600,
                  color: '#475569',
                  maxWidth: 460,
                  overflow: 'hidden',
                  display: '-webkit-box',
                  WebkitLineClamp: 3,
                  WebkitBoxOrient: 'vertical',
                }}
              >
                {previewTicket.question_text || 'Суретті билет'}
              </div>
            </div>
          ) : selectedTicket ? (
            <div className="eq-tk-focus-card">
              <div className="eq-tk-num-pill">{formatTicketLabel(selectedTicket)}</div>
              {selectedTicket.question_text && (
                <div className="eq-tk-question">{selectedTicket.question_text}</div>
              )}
              {selectedTicket.image_url && (
                <div className="eq-tk-img-wrap">
                  <img
                    src={resolveAssetUrl(selectedTicket.image_url)}
                    alt={formatTicketLabel(selectedTicket)}
                    className="eq-tk-img"
                  />
                </div>
              )}
            </div>
          ) : remainingCount === 0 ? (
            <div className="eq-tk-idle-card">
              <div className="eq-tk-idle-badge">✓</div>
              <h2 style={{ margin: '0 0 8px' }}>Барлық билеттер таңдалды!</h2>
              <p style={{ margin: 0, color: '#64748b' }}>
                {totalCount} билеттің барлығы ойнатылды. Қайта бастау үшін төмендегі батырманы
                басыңыз.
              </p>
            </div>
          ) : (
            <div className="eq-tk-deck-stack">
              <div className="eq-tk-ghost g1" />
              <div className="eq-tk-ghost g2" />
              <div className="eq-tk-idle-card">
                <div className="eq-tk-idle-badge">?</div>
                <h2 style={{ margin: '0 0 8px', fontSize: '1.3rem' }}>
                  Билет таңдауға дайынсыз ба?
                </h2>
                <p style={{ margin: 0, color: '#64748b', maxWidth: 400 }}>
                  Төмендегі батырманы бассаңыз, қалған {remainingCount} билеттің ішінен кездейсоқ
                  біреуі таңдалады.
                </p>
              </div>
            </div>
          )}
        </div>

        <div className="eq-tk-controls">
          <button
            type="button"
            className="eq-tk-btn-primary"
            disabled={isSpinning || remainingCount === 0}
            onClick={handleDraw}
          >
            {isSpinning
              ? 'Таңдалуда...'
              : remainingCount === 0
                ? 'Билеттер аяқталды'
                : 'Айналдыру / Таңдау'}
          </button>

          <button
            type="button"
            className="eq-tk-btn-reset"
            disabled={isSpinning || (usedCount === 0 && !selectedTicket)}
            onClick={handleReset}
          >
            Қайта бастау (Reset)
          </button>
        </div>
      </div>
    </div>
  );
};

export default Tickets;
