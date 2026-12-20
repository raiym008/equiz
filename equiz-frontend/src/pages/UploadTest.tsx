import React, { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { DeckEditor } from '../components/DeckEditor';
import { ticketService } from '../services/ticket.service';
import type { DeckMode } from '../types';

const MAX_DOCX_BYTES = 512 * 1024; // 0.5 MB

const UploadTest: React.FC = () => {
  const navigate = useNavigate();
  const [mode, setMode] = useState<DeckMode>('quiz');
  const [title, setTitle] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const pickTicketFile = (file: File | undefined) => {
    setError(null);
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.docx')) {
      setError('Тек .docx форматындағы файлды таңдаңыз');
      if (fileRef.current) fileRef.current.value = '';
      return;
    }
    if (file.size > MAX_DOCX_BYTES) {
      setError('Файл көлемі 0.5 МБ-тан аспауы керек');
      if (fileRef.current) fileRef.current.value = '';
      return;
    }
    setSelectedFile(file);
    if (!title.trim()) {
      setTitle(file.name.replace(/\.docx$/i, ''));
    }
  };

  const handleTicketUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFile) {
      setError('Алдымен .docx файлын таңдаңыз');
      return;
    }
    setError(null);
    setUploading(true);
    try {
      const res = await ticketService.uploadTicketsDocx(selectedFile, title);
      navigate(`/tickets/${res.deck_id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Билеттерді жүктеу сәтсіз аяқталды');
    } finally {
      setUploading(false);
    }
  };

  return (
    <div style={{ minHeight: '100vh', background: '#f6f9fe', paddingTop: 20, paddingBottom: 48 }}>
      <style>{`
        .eq-up-head {
          max-width: 1020px;
          margin: 0 auto;
          padding: 0 16px;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          flex-wrap: wrap;
        }
        .eq-up-back {
          background: #ffffff;
          border: 1px solid #e2e8f0;
          border-radius: 999px;
          padding: 8px 16px;
          font-size: 0.88rem;
          font-weight: 600;
          cursor: pointer;
          color: #1e293b;
        }
        .eq-up-back:hover { background: #f8fafc; }
        .eq-mode-switch {
          display: inline-flex;
          background: #e2e8f0;
          padding: 4px;
          border-radius: 12px;
          gap: 4px;
        }
        .eq-mode-btn {
          border: none;
          background: transparent;
          color: #475569;
          padding: 8px 16px;
          border-radius: 9px;
          font-size: 0.88rem;
          font-weight: 600;
          cursor: pointer;
          transition: all 0.15s ease;
        }
        .eq-mode-btn.active {
          background: #ffffff;
          color: #2563eb;
          font-weight: 700;
          box-shadow: 0 2px 6px rgba(15, 23, 42, 0.08);
        }
        .eq-mode-btn.active.ticket {
          color: #7c3aed;
        }
        .eq-tk-wrap {
          max-width: 660px;
          margin: 24px auto 0;
          padding: 0 16px;
          font-family: 'Inter', -apple-system, BlinkMacSystemFont, sans-serif;
        }
        .eq-tk-card {
          background: #ffffff;
          border: 1px solid #e2e8f0;
          border-radius: 18px;
          padding: 28px;
          box-shadow: 0 8px 24px rgba(15, 23, 42, 0.05);
        }
        .eq-tk-title {
          margin: 0 0 6px;
          font-size: 1.35rem;
          font-weight: 800;
          color: #0f172a;
        }
        .eq-tk-sub {
          margin: 0 0 20px;
          font-size: 0.9rem;
          color: #64748b;
          line-height: 1.5;
        }
        .eq-tk-label {
          display: block;
          font-size: 0.82rem;
          font-weight: 700;
          color: #334155;
          margin-bottom: 6px;
        }
        .eq-tk-input {
          width: 100%;
          box-sizing: border-box;
          border: 1px solid #cbd5e1;
          border-radius: 10px;
          padding: 10px 14px;
          font-size: 0.95rem;
          color: #0f172a;
          outline: none;
          margin-bottom: 18px;
        }
        .eq-tk-input:focus { border-color: #7c3aed; }
        .eq-tk-drop {
          position: relative;
          border: 2px dashed #c4b5fd;
          background: #faf5ff;
          border-radius: 14px;
          padding: 32px 20px;
          text-align: center;
          cursor: pointer;
          transition: all 0.16s ease;
          margin-bottom: 18px;
        }
        .eq-tk-drop:hover, .eq-tk-drop.drag {
          border-color: #7c3aed;
          background: #f3e8ff;
        }
        .eq-tk-drop input[type="file"] {
          position: absolute;
          inset: 0;
          opacity: 0;
          cursor: pointer;
        }
        .eq-tk-drop-main {
          font-size: 0.95rem;
          font-weight: 700;
          color: #1e293b;
          margin: 0 0 4px;
        }
        .eq-tk-drop-hint {
          font-size: 0.8rem;
          color: #64748b;
          margin: 0;
        }
        .eq-tk-err {
          background: #fef2f2;
          color: #dc2626;
          border: 1px solid #fecaca;
          padding: 10px 14px;
          border-radius: 10px;
          font-size: 0.88rem;
          margin-bottom: 16px;
        }
        .eq-tk-submit {
          width: 100%;
          border: none;
          border-radius: 11px;
          background: #7c3aed;
          color: #ffffff;
          padding: 12px 20px;
          font-size: 0.96rem;
          font-weight: 700;
          cursor: pointer;
          transition: background-color 0.15s ease;
        }
        .eq-tk-submit:hover:not(:disabled) { background: #6d28d9; }
        .eq-tk-submit:disabled { opacity: 0.55; cursor: not-allowed; }
      `}</style>

      <div className="eq-up-head">
        <button type="button" className="eq-up-back" onClick={() => navigate('/')}>
          ← Артқа
        </button>

        <div className="eq-mode-switch" role="tablist" aria-label="Материал режимі">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'quiz'}
            className={`eq-mode-btn ${mode === 'quiz' ? 'active' : ''}`}
            onClick={() => setMode('quiz')}
          >
            Тест (Quiz)
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'ticket'}
            className={`eq-mode-btn ${mode === 'ticket' ? 'active ticket' : ''}`}
            onClick={() => setMode('ticket')}
          >
            Билет жүйесі
          </button>
        </div>
      </div>

      {mode === 'quiz' ? (
        <DeckEditor onSaved={() => navigate('/')} onCancel={() => navigate('/')} />
      ) : (
        <div className="eq-tk-wrap">
          <form className="eq-tk-card" onSubmit={handleTicketUpload}>
            <h2 className="eq-tk-title">Билет жинағын жүктеу</h2>
            <p className="eq-tk-sub">
              Жауап нұсқалары жоқ сұрақтар немесе билеттер жазылған <code>.docx</code> файлын
              жүктеңіз. Парсер <code>1.</code>, <code>1)</code>, <code>Билет 1</code>,{' '}
              <code>№1</code> үлгілерін және суреттерді автоматты түрде ажыратады.
            </p>

            {error && <div className="eq-tk-err">{error}</div>}

            <label className="eq-tk-label" htmlFor="ticket-deck-title">
              Жинақ атауы
            </label>
            <input
              id="ticket-deck-title"
              type="text"
              className="eq-tk-input"
              placeholder="Мысалы: Тарих емтихан билеттері"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />

            <div
              className={`eq-tk-drop ${isDragging ? 'drag' : ''}`}
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                pickTicketFile(e.dataTransfer.files?.[0]);
              }}
            >
              <input
                ref={fileRef}
                type="file"
                accept=".docx"
                onChange={(e) => pickTicketFile(e.target.files?.[0])}
              />
              <p className="eq-tk-drop-main">
                {selectedFile
                  ? `Таңдалған файл: ${selectedFile.name}`
                  : '.docx файлын осында тартыңыз немесе басып таңдаңыз'}
              </p>
              <p className="eq-tk-drop-hint">Максималды өлшемі: 0.5 МБ</p>
            </div>

            <button
              type="submit"
              className="eq-tk-submit"
              disabled={uploading || !selectedFile}
            >
              {uploading ? 'Талдануда және жүктелуде...' : 'Билеттерді жүктеу →'}
            </button>
          </form>
        </div>
      )}
    </div>
  );
};

export default UploadTest;
