import React, { useRef, useState } from 'react';
import type {
  DeckCreatePayload,
  DeckOut,
  FlashcardDraft,
  McqDraft,
  ScoringMode,
  StudyItemDraft,
} from '../types';
import { testService } from '../services/test.service';
import { resolveAssetUrl } from '../config/env';

interface DeckEditorProps {
  initialDeck?: DeckOut | null;
  onSaved?: (deck: DeckOut) => void;
  onCancel?: () => void;
}

const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];

const TIMER_PRESETS = [
  { minutes: null, label: 'Шексіз', tag: 'Еркін оқу', badge: '∞' },
  { minutes: 5, label: '5 мин', tag: 'Блиц-тест', badge: '5м' },
  { minutes: 10, label: '10 мин', tag: 'Жылдам', badge: '10м' },
  { minutes: 15, label: '15 мин', tag: 'Стандарт', badge: '15м' },
  { minutes: 30, label: '30 мин', tag: 'Толық тест', badge: '30м' },
  { minutes: 60, label: '60 мин', tag: 'Емтихан', badge: '60м' },
];

function emptyMcq(): McqDraft {
  return {
    item_type: 'mcq',
    points: 1,
    payload: {
      question: '',
      options: { A: '', B: '', C: '', D: '' },
      correct_keys: [],
    },
  };
}

function emptyCard(): FlashcardDraft {
  return {
    item_type: 'flashcard',
    points: 1,
    payload: { front: '', back: '' },
  };
}

export const DeckEditor: React.FC<DeckEditorProps> = ({
  initialDeck,
  onSaved,
}) => {
  const [title, setTitle] = useState(initialDeck?.title ?? '');
  const [timeLimitMin, setTimeLimitMin] = useState<number | null>(
    initialDeck?.settings?.time_limit_sec
      ? Math.round(initialDeck.settings.time_limit_sec / 60)
      : null
  );
  const [instantFeedback, setInstantFeedback] = useState<boolean>(
    initialDeck?.settings?.instant_feedback ?? true
  );
  const [scoringMode, setScoringMode] = useState<ScoringMode>(
    initialDeck?.settings?.scoring_mode === 'partial' ? 'partial' : 'strict'
  );
  const [timerModalOpen, setTimerModalOpen] = useState(false);

  const [items, setItems] = useState<StudyItemDraft[]>(
    initialDeck
      ? (initialDeck.items.map((i: StudyItemDraft) => ({
          item_type: i.item_type,
          points: i.points,
          payload: i.payload,
        })) as StudyItemDraft[])
      : [emptyMcq()]
  );

  const [editingOpt, setEditingOpt] = useState<{ idx: number; key: string } | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [uploadingImgIdx, setUploadingImgIdx] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const MAX_DOCX_BYTES = 512 * 1024; // 0.5 MB
  const MAX_RAW_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB raw input (compressed <= 0.5 MB on backend)

  const processFile = async (file: File) => {
    setError(null);
    if (file.size > MAX_DOCX_BYTES) {
      setError('Файл көлемі 0.5 МБ-тан аспауы керек');
      if (fileRef.current) fileRef.current.value = '';
      return;
    }
    setParsing(true);
    try {
      const parsed = await testService.parseDocxFile(file);
      if (!title.trim()) setTitle(file.name.replace(/\.docx$/i, ''));
      setItems((prev) => {
        const isBlank =
          prev.length === 1 &&
          prev[0].item_type === 'mcq' &&
          !prev[0].payload.question.trim() &&
          !(prev[0].payload.images && prev[0].payload.images.length > 0);
        return isBlank ? parsed : [...prev, ...parsed];
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Файлды оқу сәтсіз аяқталды');
    } finally {
      setParsing(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const handleImageUpload = async (idx: number, file: File, replaceAt?: number) => {
    setError(null);
    if (!file.type.startsWith('image/')) {
      setError('Тек сурет файлын (PNG, JPG, WEBP) таңдаңыз');
      return;
    }
    if (file.size > MAX_RAW_IMAGE_BYTES) {
      setError('Бастапқы сурет көлемі 5 МБ-тан аспауы керек');
      return;
    }
    setUploadingImgIdx(idx);
    try {
      const { url } = await testService.uploadImage(file);
      setItems((prev) =>
        prev.map((it, i) => {
          if (i !== idx || it.item_type !== 'mcq') return it;
          const existing = [...(it.payload.images ?? [])];
          if (typeof replaceAt === 'number' && replaceAt >= 0 && replaceAt < existing.length) {
            existing[replaceAt] = url;
          } else {
            existing.push(url);
          }
          return {
            ...it,
            payload: { ...it.payload, images: existing },
          };
        })
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Суретті жүктеу сәтсіз аяқталды');
    } finally {
      setUploadingImgIdx(null);
    }
  };

  const removeImage = (idx: number, imgIdx: number) => {
    setItems((prev) =>
      prev.map((it, i) => {
        if (i !== idx || it.item_type !== 'mcq') return it;
        const nextImages = (it.payload.images ?? []).filter((_, j) => j !== imgIdx);
        return {
          ...it,
          payload: { ...it.payload, images: nextImages },
        };
      })
    );
  };

  const handleFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) processFile(file);
  };

  const updateItem = (idx: number, next: StudyItemDraft) => {
    setItems((prev) => prev.map((it, i) => (i === idx ? next : it)));
  };

  const removeItem = (idx: number) => {
    if (items.length <= 1) return;
    setItems((prev) => prev.filter((_, i) => i !== idx));
  };

  const toggleCorrect = (idx: number, key: string) => {
    const item = items[idx];
    if (item.item_type !== 'mcq') return;
    if (!item.payload.options[key]?.trim()) {
      setEditingOpt({ idx, key });
      setEditDraft('');
      return;
    }
    const exists = item.payload.correct_keys.includes(key);
    const correct_keys = exists
      ? item.payload.correct_keys.filter((k: string) => k !== key)
      : [...item.payload.correct_keys, key];
    updateItem(idx, { ...item, payload: { ...item.payload, correct_keys } });
  };

  const startEditOption = (idx: number, key: string, currentVal: string) => {
    setEditingOpt({ idx, key });
    setEditDraft(currentVal);
  };

  const commitEditOption = () => {
    if (!editingOpt) return;
    const { idx, key } = editingOpt;
    const item = items[idx];
    if (item && item.item_type === 'mcq') {
      updateItem(idx, {
        ...item,
        payload: {
          ...item.payload,
          options: { ...item.payload.options, [key]: editDraft.trim() },
        },
      });
    }
    setEditingOpt(null);
    setEditDraft('');
  };

  const addOption = (idx: number) => {
    const item = items[idx];
    if (item.item_type !== 'mcq') return;
    const nextKey = LETTERS.find((l) => !(l in item.payload.options));
    if (!nextKey) return;
    updateItem(idx, {
      ...item,
      payload: {
        ...item.payload,
        options: { ...item.payload.options, [nextKey]: '' },
      },
    });
    setEditingOpt({ idx, key: nextKey });
    setEditDraft('');
  };

  const removeOption = (idx: number, keyToRemove: string) => {
    const item = items[idx];
    if (item.item_type !== 'mcq') return;
    const entries = Object.entries(item.payload.options).filter(([k]) => k !== keyToRemove);
    if (entries.length < 2) return;
    updateItem(idx, {
      ...item,
      payload: {
        ...item.payload,
        options: Object.fromEntries(entries),
        correct_keys: item.payload.correct_keys.filter((k: string) => k !== keyToRemove),
      },
    });
  };

  const handleSave = async () => {
    setError(null);
    if (!title.trim()) {
      setError('Материал атауын жазыңыз.');
      return;
    }

    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it.item_type === 'mcq') {
        const hasImages = Boolean(it.payload.images && it.payload.images.length > 0);
        if (!it.payload.question.trim() && !hasImages) {
          setError(`#${i + 1} сұрақтың мәтінін жазыңыз немесе сурет қосыңыз.`);
          return;
        }
        if ((Object.values(it.payload.options) as string[]).some((v: string) => !v.trim())) {
          setError(`#${i + 1} сұрақтың барлық нұсқасын толтырыңыз.`);
          return;
        }
        if (it.payload.correct_keys.length === 0) {
          setError(`#${i + 1} сұрақтың дұрыс жауабын (бір рет басып) белгілеңіз.`);
          return;
        }
      } else if (!it.payload.front.trim() || !it.payload.back.trim()) {
        setError(`#${i + 1} карточканың екі бетін де толтырыңыз.`);
        return;
      }
    }

    setSaving(true);
    try {
      const payload: DeckCreatePayload = {
        title: title.trim(),
        description: null,
        settings: {
          time_limit_sec: timeLimitMin ? timeLimitMin * 60 : null,
          instant_feedback: instantFeedback,
          scoring_mode: scoringMode,
        },
        items,
      };
      const saved = initialDeck
        ? await testService.updateDeck(initialDeck.id, payload)
        : await testService.createDeck(payload);
      onSaved?.(saved);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Сақтау кезінде қате шықты');
    } finally {
      setSaving(false);
    }
  };

  const mcqCount = items.filter((i) => i.item_type === 'mcq').length;
  const fcCount = items.filter((i) => i.item_type === 'flashcard').length;

  return (
    <div className="eq-ce-shell">
      <style>{`
        .eq-ce-shell {
          max-width: 1020px;
          margin: 0 auto;
          padding: 16px 16px 72px;
          font-family: 'Inter', -apple-system, BlinkMacSystemFont, sans-serif;
          color: #0f172a;
        }
        .eq-ce-shell *, .eq-ce-shell *::before, .eq-ce-shell *::after { box-sizing: border-box; }

        .eq-ce-grid {
          display: grid;
          grid-template-columns: minmax(0, 1fr) 230px;
          gap: 20px;
          align-items: start;
        }

        /* Жоғарғы атау + Сақтау жолағы */
        .eq-ce-top {
          position: sticky;
          top: 10px;
          z-index: 30;
          display: flex;
          align-items: center;
          gap: 10px;
          background: rgba(255, 255, 255, 0.95);
          backdrop-filter: blur(8px);
          padding: 12px 16px;
          border-radius: 14px;
          border: 1px solid #e2e8f0;
          box-shadow: 0 6px 20px rgba(15, 23, 42, 0.05);
          margin-bottom: 12px;
        }
        .eq-ce-title {
          flex: 1;
          min-width: 0;
          border: none;
          outline: none;
          background: transparent;
          font-size: 1.08rem;
          font-weight: 700;
          color: #0f172a;
        }
        .eq-ce-title::placeholder { color: #94a3b8; font-weight: 500; }

        .eq-ce-save {
          background: #2563eb;
          color: #ffffff;
          border: none;
          padding: 8px 18px;
          border-radius: 9px;
          font-size: 0.88rem;
          font-weight: 600;
          cursor: pointer;
          white-space: nowrap;
        }
        .eq-ce-save:hover:not(:disabled) { background: #1d4ed8; }
        .eq-ce-save:disabled { opacity: 0.6; cursor: not-allowed; }

        /* Оң жақ Kahoot-стиліндегі бүйірлік панель */
        .eq-ce-rail {
          position: sticky;
          top: 10px;
          display: flex;
          flex-direction: column;
          gap: 12px;
        }
        .eq-rail-box {
          background: #ffffff;
          border: 1px solid #e2e8f0;
          border-radius: 16px;
          padding: 16px;
          box-shadow: 0 4px 16px rgba(15, 23, 42, 0.03);
        }
        .eq-rail-label {
          font-size: 0.74rem;
          font-weight: 700;
          text-transform: uppercase;
          letter-spacing: 0.05em;
          color: #94a3b8;
          margin: 0 0 10px 0;
        }
        .eq-time-trigger {
          width: 100%;
          display: flex;
          align-items: center;
          gap: 12px;
          padding: 12px;
          border-radius: 12px;
          border: 1.5px solid #e2e8f0;
          background: #f8fafc;
          cursor: pointer;
          text-align: left;
          transition: all 0.16s ease;
        }
        .eq-time-trigger:hover {
          border-color: #2563eb;
          background: #eff6ff;
        }
        .eq-time-trigger.active {
          border-color: #93c5fd;
          background: #eff6ff;
        }
        .eq-time-emblem {
          width: 38px;
          height: 38px;
          border-radius: 10px;
          background: #ffffff;
          color: #2563eb;
          display: flex;
          align-items: center;
          justify-content: center;
          box-shadow: 0 2px 8px rgba(37, 99, 235, 0.12);
          flex-shrink: 0;
        }
        .eq-time-val {
          display: block;
          font-size: 0.96rem;
          font-weight: 700;
          color: #0f172a;
        }
        .eq-time-sub {
          display: block;
          font-size: 0.75rem;
          color: #64748b;
        }
        .eq-setting-group {
          margin-top: 14px;
          padding-top: 14px;
          border-top: 1px solid #f1f5f9;
        }
        .eq-setting-title {
          font-size: 0.78rem;
          font-weight: 700;
          color: #334155;
          margin: 0 0 8px 0;
        }
        .eq-seg-col {
          display: flex;
          flex-direction: column;
          gap: 6px;
        }
        .eq-seg-btn {
          width: 100%;
          text-align: left;
          padding: 9px 11px;
          border-radius: 10px;
          border: 1.5px solid #e2e8f0;
          background: #f8fafc;
          color: #475569;
          font-size: 0.8rem;
          font-weight: 600;
          cursor: pointer;
          transition: all var(--eq-transition, 180ms ease);
        }
        .eq-seg-btn:hover {
          border-color: #cbd5e1;
          background: #ffffff;
        }
        .eq-seg-btn.active {
          border-color: var(--color-primary, #2563eb);
          background: var(--color-primary-bg, #dbeafe);
          color: #1e3a8a;
          font-weight: 700;
        }
        .eq-seg-row {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 6px;
        }
        .eq-seg-row .eq-seg-btn {
          text-align: center;
          padding: 8px 6px;
        }
        .eq-ce-tag.multi {
          background: var(--color-partial-bg, #fef3c7);
          color: var(--color-partial, #d97706);
        }

        .eq-rail-stats {
          display: flex;
          flex-direction: column;
          gap: 8px;
          font-size: 0.86rem;
          color: #475569;
        }
        .eq-rail-stat-row {
          display: flex;
          justify-content: space-between;
          align-items: center;
        }
        .eq-rail-stat-row strong { color: #0f172a; }

        /* Таймер таңдау модальды карточкалары */
        .eq-tm-overlay {
          position: fixed;
          inset: 0;
          background: rgba(15, 23, 42, 0.45);
          backdrop-filter: blur(4px);
          display: flex;
          align-items: center;
          justify-content: center;
          z-index: 100;
          padding: 16px;
        }
        .eq-tm-modal {
          background: #ffffff;
          border-radius: 20px;
          padding: 24px;
          max-width: 480px;
          width: 100%;
          box-shadow: 0 24px 48px rgba(15, 23, 42, 0.18);
        }
        .eq-tm-head {
          display: flex;
          justify-content: space-between;
          align-items: center;
          margin-bottom: 16px;
        }
        .eq-tm-head h3 {
          margin: 0;
          font-size: 1.12rem;
          font-weight: 800;
        }
        .eq-tm-close {
          border: none;
          background: #f1f5f9;
          width: 30px;
          height: 30px;
          border-radius: 999px;
          cursor: pointer;
          color: #475569;
          font-weight: 700;
        }
        .eq-tm-grid {
          display: grid;
          grid-template-columns: repeat(3, 1fr);
          gap: 10px;
        }
        .eq-tm-card {
          display: flex;
          flex-direction: column;
          align-items: center;
          text-align: center;
          padding: 16px 10px;
          border-radius: 14px;
          border: 1.5px solid #e2e8f0;
          background: #f8fafc;
          cursor: pointer;
          transition: all 0.15s ease;
        }
        .eq-tm-card:hover {
          border-color: #93c5fd;
          background: #eff6ff;
          transform: translateY(-2px);
        }
        .eq-tm-card.selected {
          border-color: #2563eb;
          background: #eff6ff;
          box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.15);
        }
        .eq-tm-badge {
          width: 46px;
          height: 46px;
          border-radius: 14px;
          background: #ffffff;
          border: 1px solid #e2e8f0;
          color: #2563eb;
          font-size: 1rem;
          font-weight: 800;
          display: flex;
          align-items: center;
          justify-content: center;
          margin-bottom: 8px;
          box-shadow: 0 3px 10px rgba(37, 99, 235, 0.08);
        }
        .eq-tm-card.selected .eq-tm-badge {
          background: #2563eb;
          border-color: #2563eb;
          color: #ffffff;
        }
        .eq-tm-title {
          font-size: 0.92rem;
          font-weight: 700;
          color: #0f172a;
        }
        .eq-tm-tag {
          font-size: 0.72rem;
          color: #64748b;
          margin-top: 2px;
        }

        /* Компакт Smart Import (.docx) */
        .eq-ce-import {
          position: relative;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          padding: 11px 16px;
          margin-bottom: 16px;
          border-radius: 14px;
          background: linear-gradient(135deg, #eff6ff 0%, #f5f3ff 100%);
          border: 1.5px dashed #93c5fd;
          cursor: pointer;
          transition: all 0.18s ease;
        }
        .eq-ce-import:hover, .eq-ce-import.drag {
          border-color: #2563eb;
          background: linear-gradient(135deg, #dbeafe 0%, #ede9fe 100%);
        }
        .eq-ce-import input[type="file"] {
          position: absolute;
          inset: 0;
          opacity: 0;
          cursor: pointer;
        }
        .eq-ce-import-left { display: flex; align-items: center; gap: 10px; }
        .eq-ce-import-ico {
          width: 34px;
          height: 34px;
          border-radius: 9px;
          background: #ffffff;
          color: #2563eb;
          display: flex;
          align-items: center;
          justify-content: center;
          box-shadow: 0 2px 6px rgba(37, 99, 235, 0.12);
          flex-shrink: 0;
        }
        .eq-ce-import-title { margin: 0; font-size: 0.88rem; font-weight: 700; color: #0f172a; }
        .eq-ce-import-sub { margin: 0; font-size: 0.76rem; color: #475569; }
        .eq-ce-import-pill {
          background: #0f172a;
          color: #ffffff;
          font-size: 0.76rem;
          font-weight: 600;
          padding: 6px 12px;
          border-radius: 999px;
          white-space: nowrap;
        }

        .eq-ce-err {
          background: #fef2f2;
          color: #dc2626;
          padding: 10px 14px;
          border-radius: 10px;
          font-size: 0.86rem;
          font-weight: 500;
          margin-bottom: 14px;
        }

        .eq-ce-list { display: flex; flex-direction: column; gap: 12px; }
        .eq-ce-card {
          background: #ffffff;
          border: 1px solid #e2e8f0;
          border-left: 3.5px solid #cbd5e1;
          border-radius: 14px;
          padding: 14px 16px;
        }
        .eq-ce-card.mcq { border-left-color: #2563eb; }
        .eq-ce-card.fc { border-left-color: #8b5cf6; }

        .eq-ce-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; }
        .eq-ce-meta { display: flex; align-items: center; gap: 7px; }
        .eq-ce-num { font-size: 0.8rem; font-weight: 700; color: #64748b; }
        .eq-ce-tag {
          font-size: 0.72rem;
          font-weight: 600;
          padding: 2px 8px;
          border-radius: 6px;
          background: #eff6ff;
          color: #2563eb;
        }
        .eq-ce-tag.fc { background: #f3e8ff; color: #7c3aed; }

        .eq-ce-tools { display: flex; align-items: center; gap: 6px; }
        .eq-ce-pts {
          border: 1px solid #e2e8f0;
          background: #ffffff;
          color: #64748b;
          font-size: 0.75rem;
          font-weight: 600;
          padding: 3px 9px;
          border-radius: 7px;
          cursor: pointer;
        }
        .eq-ce-pts.active { background: #fef3c7; border-color: #fcd34d; color: #b45309; }
        .eq-ce-img-btn {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          border: 1px solid #bfdbfe;
          background: #eff6ff;
          color: #1d4ed8;
          font-size: 0.75rem;
          font-weight: 600;
          padding: 3px 9px;
          border-radius: 7px;
          cursor: pointer;
          transition: all 0.14s ease;
        }
        .eq-ce-img-btn:hover { background: #dbeafe; border-color: #93c5fd; }
        .eq-ce-img-btn.busy { opacity: 0.65; pointer-events: none; }
        .eq-ce-spin {
          width: 12px;
          height: 12px;
          border: 2px solid #93c5fd;
          border-top-color: #1d4ed8;
          border-radius: 999px;
          animation: eq-spin 0.7s linear infinite;
        }
        @keyframes eq-spin { to { transform: rotate(360deg); } }
        .eq-ce-img-above {
          display: flex;
          flex-wrap: wrap;
          gap: 10px;
          margin-bottom: 10px;
        }
        .eq-ce-img-box {
          position: relative;
          display: inline-flex;
          flex-direction: column;
          align-items: center;
          background: #f8fafc;
          border: 1px solid #e2e8f0;
          border-radius: 10px;
          padding: 8px;
          max-width: 100%;
        }
        .eq-ce-img-preview {
          max-height: 18rem;
          max-width: 100%;
          object-fit: contain;
          border-radius: 0.5rem;
          display: block;
        }
        .eq-ce-img-actions {
          display: flex;
          gap: 6px;
          margin-top: 7px;
        }
        .eq-ce-img-act {
          font-size: 0.72rem;
          font-weight: 600;
          padding: 3px 8px;
          border-radius: 6px;
          border: 1px solid #cbd5e1;
          background: #ffffff;
          color: #334155;
          cursor: pointer;
        }
        .eq-ce-img-act:hover { background: #f1f5f9; }
        .eq-ce-img-act.danger { border-color: #fecaca; color: #dc2626; background: #fef2f2; }
        .eq-ce-img-act.danger:hover { background: #fee2e2; }
        .eq-ce-del {
          border: none;
          background: transparent;
          color: #94a3b8;
          font-size: 0.95rem;
          cursor: pointer;
          padding: 2px 6px;
          border-radius: 6px;
        }
        .eq-ce-del:hover:not(:disabled) { background: #fef2f2; color: #dc2626; }
        .eq-ce-del:disabled { opacity: 0.3; cursor: not-allowed; }

        .eq-ce-q {
          width: 100%;
          border: 1px solid #e2e8f0;
          border-radius: 9px;
          padding: 9px 11px;
          font-family: inherit;
          font-size: 0.93rem;
          font-weight: 600;
          color: #0f172a;
          outline: none;
          resize: vertical;
          margin-bottom: 8px;
        }
        .eq-ce-q:focus { border-color: #2563eb; }

        .eq-ce-hint { font-size: 0.73rem; color: #94a3b8; margin-bottom: 7px; }
        .eq-ce-opts { display: flex; flex-direction: column; gap: 6px; }
        .eq-ce-opt {
          display: flex;
          align-items: center;
          gap: 10px;
          padding: 8px 10px;
          border-radius: 10px;
          border: 1px solid #e2e8f0;
          background: #f8fafc;
          cursor: pointer;
          user-select: none;
          transition: all 0.12s ease;
        }
        .eq-ce-opt:hover { border-color: #cbd5e1; background: #f1f5f9; }
        .eq-ce-opt.correct { background: #ecfdf5; border-color: #6ee7b7; }
        .eq-ce-opt.editing {
          background: #ffffff;
          border-color: #2563eb;
          box-shadow: 0 0 0 2px rgba(37, 99, 235, 0.12);
          cursor: text;
        }
        .eq-ce-key {
          width: 26px;
          height: 26px;
          border-radius: 7px;
          background: #ffffff;
          border: 1px solid #cbd5e1;
          color: #475569;
          font-weight: 700;
          font-size: 0.8rem;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          flex-shrink: 0;
        }
        .eq-ce-opt.correct .eq-ce-key { background: #10b981; border-color: #10b981; color: #ffffff; }
        .eq-ce-opt-txt { flex: 1; font-size: 0.9rem; color: #1e293b; }
        .eq-ce-opt-txt.empty { color: #94a3b8; font-style: italic; }
        .eq-ce-opt.correct .eq-ce-opt-txt { color: #065f46; font-weight: 500; }
        .eq-ce-opt-ok {
          font-size: 0.72rem;
          font-weight: 700;
          color: #059669;
          background: #d1fae5;
          padding: 2px 7px;
          border-radius: 6px;
        }
        .eq-ce-opt-del {
          border: none;
          background: transparent;
          color: #94a3b8;
          font-size: 0.82rem;
          cursor: pointer;
          padding: 2px 5px;
          border-radius: 5px;
        }
        .eq-ce-opt-del:hover { color: #dc2626; background: #fee2e2; }
        .eq-ce-inline {
          flex: 1;
          border: none;
          outline: none;
          background: transparent;
          font-family: inherit;
          font-size: 0.9rem;
          color: #0f172a;
        }
        .eq-ce-add-opt {
          margin-top: 7px;
          border: none;
          background: transparent;
          color: #2563eb;
          font-size: 0.8rem;
          font-weight: 600;
          cursor: pointer;
          padding: 2px 0;
        }

        .eq-ce-fc-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
        .eq-ce-fc-in {
          width: 100%;
          border: 1px solid #e2e8f0;
          border-radius: 9px;
          padding: 9px 11px;
          font-family: inherit;
          font-size: 0.9rem;
          outline: none;
          resize: vertical;
        }
        .eq-ce-fc-in:focus { border-color: #7c3aed; }
        .eq-ce-fc-in.back { background: #faf5ff; border-color: #e9d5ff; }

        .eq-ce-bottom { display: flex; gap: 10px; margin-top: 14px; }
        .eq-ce-add {
          flex: 1;
          padding: 11px;
          border-radius: 12px;
          border: 1.5px dashed #cbd5e1;
          background: #ffffff;
          color: #334155;
          font-size: 0.88rem;
          font-weight: 600;
          cursor: pointer;
        }
        .eq-ce-add:hover { border-color: #2563eb; color: #2563eb; background: #eff6ff; }
        .eq-ce-add.fc:hover { border-color: #7c3aed; color: #7c3aed; background: #faf5ff; }

        @media (max-width: 860px) {
          .eq-ce-grid { grid-template-columns: 1fr; }
          .eq-ce-rail { position: static; order: -1; }
        }
        @media (max-width: 600px) {
          .eq-tm-grid { grid-template-columns: repeat(2, 1fr); }
          .eq-ce-import { flex-direction: column; align-items: flex-start; }
          .eq-ce-fc-grid, .eq-ce-bottom { grid-template-columns: 1fr; flex-direction: column; }
        }
      `}</style>

      <div className="eq-ce-grid">
        <div>
          <div className="eq-ce-top">
            <input
              type="text"
              className="eq-ce-title"
              placeholder="Материал атауын жазыңыз..."
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
            <button
              type="button"
              className="eq-ce-save"
              onClick={handleSave}
              disabled={saving}
            >
              {saving ? 'Сақталуда...' : 'Сақтау'}
            </button>
          </div>

          <div
            className={`eq-ce-import ${isDragging ? 'drag' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              const dropped = e.dataTransfer.files?.[0];
              if (dropped) processFile(dropped);
            }}
          >
            <input ref={fileRef} type="file" accept=".docx" onChange={handleFile} />
            <div className="eq-ce-import-left">
              <div className="eq-ce-import-ico">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 16V4m0 0l-4 4m4-4l4 4" />
                  <path strokeLinecap="round" strokeLinejoin="round" d="M4 17v2a2 2 0 002 2h12a2 2 0 002-2v-2" />
                </svg>
              </div>
              <div>
                <p className="eq-ce-import-title">
                  {parsing ? 'Сұрақтар талдануда...' : 'Word (.docx) файлы дайын ба?'}
                </p>
                <p className="eq-ce-import-sub">
                  Файлды осында тастаңыз (макс. 0.5 МБ) — сұрақтар мен суреттер өзі жиналады
                </p>
              </div>
            </div>
            <span className="eq-ce-import-pill">
              {parsing ? 'Күте тұрыңыз...' : 'Файлдан тарту →'}
            </span>
          </div>

          {error && <div className="eq-ce-err">{error}</div>}

          <div className="eq-ce-list">
            {items.map((item, idx) => (
              <div
                key={idx}
                className={`eq-ce-card ${item.item_type === 'flashcard' ? 'fc' : 'mcq'}`}
              >
                <div className="eq-ce-head">
                  <div className="eq-ce-meta">
                    <span className="eq-ce-num">#{idx + 1}</span>
                    <span className={`eq-ce-tag ${item.item_type === 'flashcard' ? 'fc' : ''}`}>
                      {item.item_type === 'mcq' ? 'Тест' : 'Карточка'}
                    </span>
                    {item.item_type === 'mcq' && item.payload.correct_keys.length > 1 && (
                      <span className="eq-ce-tag multi">
                        Бірнеше жауап ({item.payload.correct_keys.length})
                      </span>
                    )}
                  </div>

                  <div className="eq-ce-tools">
                    {item.item_type === 'mcq' && (
                      <>
                        <label
                          className={`eq-ce-img-btn ${uploadingImgIdx === idx ? 'busy' : ''}`}
                          title="Компьютерден сурет қосу"
                        >
                          <input
                            type="file"
                            accept="image/png,image/jpeg,image/webp,image/*"
                            style={{ display: 'none' }}
                            disabled={uploadingImgIdx !== null}
                            onChange={(e) => {
                              const f = e.target.files?.[0];
                              e.target.value = '';
                              if (f) handleImageUpload(idx, f);
                            }}
                          />
                          {uploadingImgIdx === idx ? (
                            <>
                              <span className="eq-ce-spin" />
                              <span>Жүктелуде...</span>
                            </>
                          ) : (
                            <>
                              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                                <rect x="3" y="3" width="18" height="18" rx="3" />
                                <circle cx="8.5" cy="8.5" r="1.5" />
                                <path d="M21 15l-5-5L5 21" />
                              </svg>
                              <span>Сурет қосу</span>
                            </>
                          )}
                        </label>
                        <button
                          type="button"
                          className={`eq-ce-pts ${item.points === 2 ? 'active' : ''}`}
                          onClick={() =>
                            updateItem(idx, { ...item, points: item.points === 1 ? 2 : 1 })
                          }
                          title="Ұпай санын ауыстыру"
                        >
                          {item.points} ұпай
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      className="eq-ce-del"
                      disabled={items.length <= 1}
                      onClick={() => removeItem(idx)}
                      title="Өшіру"
                    >
                      ✕
                    </button>
                  </div>
                </div>

                {item.item_type === 'mcq' ? (
                  <div>
                    {item.payload.images && item.payload.images.length > 0 && (
                      <div className="eq-ce-img-above">
                        {item.payload.images.map((src, imgIdx) => (
                          <div key={imgIdx} className="eq-ce-img-box">
                            <img
                              src={resolveAssetUrl(src)}
                              alt={`Сұрақ суреті ${imgIdx + 1}`}
                              className="eq-ce-img-preview max-h-72 object-contain rounded-lg"
                            />
                            <div className="eq-ce-img-actions">
                              <label className="eq-ce-img-act">
                                <input
                                  type="file"
                                  accept="image/png,image/jpeg,image/webp,image/*"
                                  style={{ display: 'none' }}
                                  disabled={uploadingImgIdx !== null}
                                  onChange={(e) => {
                                    const f = e.target.files?.[0];
                                    e.target.value = '';
                                    if (f) handleImageUpload(idx, f, imgIdx);
                                  }}
                                />
                                Ауыстыру
                              </label>
                              <button
                                type="button"
                                className="eq-ce-img-act danger"
                                onClick={() => removeImage(idx, imgIdx)}
                              >
                                Өшіру ✕
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    <textarea
                      className="eq-ce-q"
                      rows={2}
                      placeholder="Сұрақ мәтіні..."
                      value={item.payload.question}
                      onChange={(e) =>
                        updateItem(idx, {
                          ...item,
                          payload: { ...item.payload, question: e.target.value },
                        })
                      }
                    />

                    <div className="eq-ce-hint">
                      1× басу — дұрыс жауап · 2× басу — мәтінді өңдеу
                    </div>

                    <div className="eq-ce-opts">
                      {(Object.entries(item.payload.options) as [string, string][]).map(([key, val]) => {
                        const isCorrect = item.payload.correct_keys.includes(key);
                        const isEditing = editingOpt?.idx === idx && editingOpt?.key === key;

                        return (
                          <div
                            key={key}
                            className={`eq-ce-opt ${isCorrect ? 'correct' : ''} ${
                              isEditing ? 'editing' : ''
                            }`}
                            onClick={() => {
                              if (!isEditing) toggleCorrect(idx, key);
                            }}
                            onDoubleClick={(e) => {
                              e.stopPropagation();
                              startEditOption(idx, key, val);
                            }}
                          >
                            <span className="eq-ce-key">{key}</span>

                            {isEditing ? (
                              <input
                                type="text"
                                autoFocus
                                className="eq-ce-inline"
                                placeholder={`${key} нұсқасын жазыңыз...`}
                                value={editDraft}
                                onClick={(e) => e.stopPropagation()}
                                onChange={(e) => setEditDraft(e.target.value)}
                                onBlur={commitEditOption}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') commitEditOption();
                                  if (e.key === 'Escape') {
                                    setEditingOpt(null);
                                    setEditDraft('');
                                  }
                                }}
                              />
                            ) : (
                              <span className={`eq-ce-opt-txt ${!val.trim() ? 'empty' : ''}`}>
                                {val.trim() || `${key} нұсқасын жазу үшін басыңыз...`}
                              </span>
                            )}

                            {isCorrect && !isEditing && (
                              <span className="eq-ce-opt-ok">Дұрыс ✓</span>
                            )}

                            {Object.keys(item.payload.options).length > 2 && !isEditing && (
                              <button
                                type="button"
                                className="eq-ce-opt-del"
                                title="Нұсқаны өшіру"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  removeOption(idx, key);
                                }}
                              >
                                ✕
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    {Object.keys(item.payload.options).length < LETTERS.length && (
                      <button
                        type="button"
                        className="eq-ce-add-opt"
                        onClick={() => addOption(idx)}
                      >
                        + Нұсқа қосу
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="eq-ce-fc-grid">
                    <textarea
                      className="eq-ce-fc-in"
                      rows={2}
                      placeholder="Сұрақ / Термин (алдыңғы беті)"
                      value={item.payload.front}
                      onChange={(e) =>
                        updateItem(idx, {
                          ...item,
                          payload: { ...item.payload, front: e.target.value },
                        })
                      }
                    />
                    <textarea
                      className="eq-ce-fc-in back"
                      rows={2}
                      placeholder="Жауап / Анықтама (артқы беті)"
                      value={item.payload.back}
                      onChange={(e) =>
                        updateItem(idx, {
                          ...item,
                          payload: { ...item.payload, back: e.target.value },
                        })
                      }
                    />
                  </div>
                )}
              </div>
            ))}
          </div>

          <div className="eq-ce-bottom">
            <button
              type="button"
              className="eq-ce-add"
              onClick={() => setItems((prev) => [...prev, emptyMcq()])}
            >
              + Сұрақ қосу
            </button>
            <button
              type="button"
              className="eq-ce-add fc"
              onClick={() => setItems((prev) => [...prev, emptyCard()])}
            >
              + Карточка қосу
            </button>
          </div>
        </div>

        {/* Оң жақ Kahoot-стиліндегі баптау панелі */}
        <aside className="eq-ce-rail">
          <div className="eq-rail-box">
            <p className="eq-rail-label">Баптаулар</p>
            <button
              type="button"
              className={`eq-time-trigger ${timeLimitMin ? 'active' : ''}`}
              onClick={() => setTimerModalOpen(true)}
            >
              <span className="eq-time-emblem">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                  <circle cx="12" cy="13" r="8" />
                  <path strokeLinecap="round" d="M12 9v4l2.5 2.5M9.5 3h5" />
                </svg>
              </span>
              <div>
                <span className="eq-time-val">
                  {timeLimitMin ? `${timeLimitMin} минут` : 'Уақыт: Шексіз'}
                </span>
                <span className="eq-time-sub">Өзгерту үшін басыңыз</span>
              </div>
            </button>

            <div className="eq-setting-group">
              <p className="eq-setting-title">Тексеру режимі</p>
              <div className="eq-seg-col">
                <button
                  type="button"
                  className={`eq-seg-btn ${!instantFeedback ? 'active' : ''}`}
                  onClick={() => setInstantFeedback(false)}
                >
                  Емтихан (соңында тексеру)
                </button>
                <button
                  type="button"
                  className={`eq-seg-btn ${instantFeedback ? 'active' : ''}`}
                  onClick={() => setInstantFeedback(true)}
                >
                  Жаттығу (бірден тексеру)
                </button>
              </div>
            </div>

            <div className="eq-setting-group">
              <p className="eq-setting-title">Көп жауапты бағалау</p>
              <div className="eq-seg-row">
                <button
                  type="button"
                  className={`eq-seg-btn ${scoringMode === 'strict' ? 'active' : ''}`}
                  onClick={() => setScoringMode('strict')}
                >
                  Қатаң
                </button>
                <button
                  type="button"
                  className={`eq-seg-btn ${scoringMode === 'partial' ? 'active' : ''}`}
                  onClick={() => setScoringMode('partial')}
                >
                  Ішінара балл
                </button>
              </div>
            </div>
          </div>

          <div className="eq-rail-box">
            <p className="eq-rail-label">Құрамы</p>
            <div className="eq-rail-stats">
              <div className="eq-rail-stat-row">
                <span>Тест сұрақтары</span>
                <strong>{mcqCount}</strong>
              </div>
              <div className="eq-rail-stat-row">
                <span>Карточкалар</span>
                <strong>{fcCount}</strong>
              </div>
            </div>
          </div>
        </aside>
      </div>

      {/* Креативті уақыт таңдау карточкалары */}
      {timerModalOpen && (
        <div className="eq-tm-overlay" onClick={() => setTimerModalOpen(false)}>
          <div className="eq-tm-modal" onClick={(e) => e.stopPropagation()}>
            <div className="eq-tm-head">
              <h3>Тест уақытын таңдаңыз</h3>
              <button
                type="button"
                className="eq-tm-close"
                onClick={() => setTimerModalOpen(false)}
              >
                ✕
              </button>
            </div>
            <div className="eq-tm-grid">
              {TIMER_PRESETS.map((preset) => {
                const isSelected = timeLimitMin === preset.minutes;
                return (
                  <button
                    key={String(preset.minutes)}
                    type="button"
                    className={`eq-tm-card ${isSelected ? 'selected' : ''}`}
                    onClick={() => {
                      setTimeLimitMin(preset.minutes);
                      setTimerModalOpen(false);
                    }}
                  >
                    <span className="eq-tm-badge">{preset.badge}</span>
                    <span className="eq-tm-title">{preset.label}</span>
                    <span className="eq-tm-tag">{preset.tag}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};