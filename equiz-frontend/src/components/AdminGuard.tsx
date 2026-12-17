import React, { useEffect, useState } from 'react';
import { Outlet } from 'react-router-dom';
import {
  ADMIN_UNAUTHORIZED_EVENT,
  ApiError,
  api,
  clearAdminKey,
  getAdminKey,
  setAdminKey,
} from '../services/api';

interface AdminGuardProps {
  children?: React.ReactNode;
}

const AdminGuard: React.FC<AdminGuardProps> = ({ children }) => {
  const [status, setStatus] = useState<'checking' | 'locked' | 'authenticated'>(() =>
    getAdminKey() ? 'checking' : 'locked'
  );
  const [keyInput, setKeyInput] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const handleUnauthorized = () => {
      setStatus((prev) => {
        if (prev === 'authenticated') {
          setError('Сессия аяқталды немесе кілт жарамсыз. Қайта кіріңіз.');
        }
        return 'locked';
      });
    };

    window.addEventListener(ADMIN_UNAUTHORIZED_EVENT, handleUnauthorized);
    return () => {
      window.removeEventListener(ADMIN_UNAUTHORIZED_EVENT, handleUnauthorized);
    };
  }, []);

  useEffect(() => {
    const existingKey = getAdminKey();
    if (!existingKey) {
      setStatus('locked');
      return;
    }

    const controller = new AbortController();
    api
      .get<{ ok: boolean }>('/api/admin/verify', { signal: controller.signal })
      .then((res) => {
        if (res?.ok) {
          setStatus('authenticated');
        } else {
          clearAdminKey();
          setStatus('locked');
        }
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        clearAdminKey();
        if (err instanceof ApiError && err.status !== 401) {
          setError(err.message);
        }
        setStatus('locked');
      });

    return () => controller.abort();
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const candidate = keyInput.trim();
    if (!candidate || submitting) return;

    setSubmitting(true);
    setError(null);

    try {
      const res = await api.get<{ ok: boolean }>('/api/admin/verify', {
        headers: { 'X-Admin-Key': candidate },
      });
      if (res?.ok) {
        setAdminKey(candidate);
        setKeyInput('');
        setStatus('authenticated');
      } else {
        setError('Әкімші кілті қате');
      }
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 401) {
          setError('Әкімші кілті қате');
        } else {
          setError(err.message);
        }
      } else {
        setError('Сервермен байланыс орнату мүмкін болмады');
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (status === 'authenticated') {
    return children ? <>{children}</> : <Outlet />;
  }

  return (
    <div className="ag-backdrop">
      <style>{`
        .ag-backdrop {
          min-height: 100vh;
          min-height: 100dvh;
          display: flex;
          align-items: center;
          justify-content: center;
          padding: 24px 16px;
          background: #f6f9fe;
          font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
          color: #0f172a;
          box-sizing: border-box;
        }
        .ag-card {
          width: 100%;
          max-width: 400px;
          background: #ffffff;
          border: 1px solid #e2e8f0;
          border-radius: 20px;
          padding: 32px 28px;
          box-shadow: 0 12px 32px -12px rgba(15, 23, 42, 0.08), 0 1px 3px rgba(15, 23, 42, 0.04);
        }
        .ag-icon-wrap {
          width: 48px;
          height: 48px;
          border-radius: 14px;
          background: #eff6ff;
          border: 1px solid #dbeafe;
          color: #2563eb;
          display: flex;
          align-items: center;
          justify-content: center;
          margin: 0 auto 18px;
        }
        .ag-title {
          margin: 0 0 6px;
          text-align: center;
          font-size: 1.35rem;
          font-weight: 800;
          color: #0f172a;
          letter-spacing: -0.02em;
        }
        .ag-subtitle {
          margin: 0 0 22px;
          text-align: center;
          font-size: 0.9rem;
          color: #64748b;
          line-height: 1.45;
        }
        .ag-label {
          display: block;
          font-size: 0.86rem;
          font-weight: 700;
          color: #334155;
          margin-bottom: 8px;
        }
        .ag-input {
          width: 100%;
          box-sizing: border-box;
          padding: 13px 14px;
          border-radius: 12px;
          border: 1.5px solid #cbd5e1;
          font-size: 0.96rem;
          color: #0f172a;
          background: #ffffff;
          outline: none;
          transition: border-color 0.15s ease, box-shadow 0.15s ease;
        }
        .ag-input:focus {
          border-color: #2563eb;
          box-shadow: 0 0 0 4px rgba(37, 99, 235, 0.12);
        }
        .ag-error {
          margin-top: 12px;
          padding: 10px 12px;
          border-radius: 10px;
          background: #fef2f2;
          border: 1px solid #fecaca;
          color: #dc2626;
          font-size: 0.86rem;
          font-weight: 600;
        }
        .ag-btn {
          width: 100%;
          margin-top: 18px;
          padding: 13px 18px;
          border-radius: 12px;
          border: none;
          background: #2563eb;
          color: #ffffff;
          font-size: 0.96rem;
          font-weight: 700;
          cursor: pointer;
          box-shadow: 0 6px 16px -4px rgba(37, 99, 235, 0.32);
          transition: background-color 0.15s ease, opacity 0.15s ease;
        }
        .ag-btn:hover:not(:disabled) {
          background: #1d4ed8;
        }
        .ag-btn:disabled {
          opacity: 0.55;
          cursor: not-allowed;
          box-shadow: none;
        }
        .ag-checking {
          text-align: center;
          font-size: 0.92rem;
          color: #64748b;
          padding: 12px 0;
        }
      `}</style>

      <div className="ag-card">
        <div className="ag-icon-wrap" aria-hidden="true">
          <svg
            width="22"
            height="22"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
            <path d="M7 11V7a5 5 0 0 1 10 0v4" />
          </svg>
        </div>

        <h1 className="ag-title">Әкімші панелі</h1>
        <p className="ag-subtitle">Жүйеге кіру үшін құпия кілтті енгізіңіз</p>

        {status === 'checking' ? (
          <div className="ag-checking">Тексерілуде...</div>
        ) : (
          <form onSubmit={handleSubmit}>
            <label htmlFor="equiz-admin-key-input" className="ag-label">
              Құпия кілт
            </label>
            <input
              id="equiz-admin-key-input"
              type="password"
              autoComplete="current-password"
              autoFocus
              required
              className="ag-input"
              placeholder="••••••••••••"
              value={keyInput}
              onChange={(e) => setKeyInput(e.target.value)}
            />

            {error && (
              <div className="ag-error" role="alert">
                {error}
              </div>
            )}

            <button
              type="submit"
              className="ag-btn"
              disabled={submitting || !keyInput.trim()}
            >
              {submitting ? 'Тексерілуде...' : 'Кіру'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
};

export default AdminGuard;
