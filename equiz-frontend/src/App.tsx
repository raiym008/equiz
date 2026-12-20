import React, { Suspense } from 'react';
import { BrowserRouter as Router, Routes, Route } from 'react-router-dom';
import PublicQuiz from './pages/share/PublicQuiz';
import './App.css';

const EmptyComponent: React.FC = () => null;

const AdminGuard =
  import.meta.env.VITE_APP_MODE === 'public'
    ? EmptyComponent
    : React.lazy(() => import('./components/AdminGuard'));
const Home =
  import.meta.env.VITE_APP_MODE === 'public'
    ? EmptyComponent
    : React.lazy(() => import('./pages/Home'));
const SharedTests =
  import.meta.env.VITE_APP_MODE === 'public'
    ? EmptyComponent
    : React.lazy(() => import('./pages/share/SharedTests'));
const Results =
  import.meta.env.VITE_APP_MODE === 'public'
    ? EmptyComponent
    : React.lazy(() => import('./pages/Results'));
const Settings =
  import.meta.env.VITE_APP_MODE === 'public'
    ? EmptyComponent
    : React.lazy(() => import('./pages/Settings'));
const UploadTest =
  import.meta.env.VITE_APP_MODE === 'public'
    ? EmptyComponent
    : React.lazy(() => import('./pages/UploadTest'));
const EditTest =
  import.meta.env.VITE_APP_MODE === 'public'
    ? EmptyComponent
    : React.lazy(() => import('./pages/EditTest'));
const Flashcards =
  import.meta.env.VITE_APP_MODE === 'public'
    ? EmptyComponent
    : React.lazy(() => import('./pages/Flashcards'));
const Tickets =
  import.meta.env.VITE_APP_MODE === 'public'
    ? EmptyComponent
    : React.lazy(() => import('./pages/Tickets'));
const Quiz =
  import.meta.env.VITE_APP_MODE === 'public'
    ? EmptyComponent
    : React.lazy(() => import('./pages/Quiz'));
const Result =
  import.meta.env.VITE_APP_MODE === 'public'
    ? EmptyComponent
    : React.lazy(() => import('./pages/Result'));

const NotFoundPage: React.FC = () => (
  <div
    style={{
      minHeight: '100vh',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      padding: '24px 16px',
      background: '#f6f9fe',
      fontFamily:
        "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
      color: '#0f172a',
      boxSizing: 'border-box',
    }}
  >
    <div
      style={{
        width: '100%',
        maxWidth: 400,
        background: '#ffffff',
        border: '1px solid #e2e8f0',
        borderRadius: 20,
        padding: '32px 26px',
        textAlign: 'center',
        boxShadow: '0 10px 28px -12px rgba(15, 23, 42, 0.08)',
      }}
    >
      <div
        style={{
          display: 'inline-block',
          padding: '4px 12px',
          borderRadius: 999,
          background: '#eff6ff',
          color: '#2563eb',
          fontSize: '0.82rem',
          fontWeight: 700,
          marginBottom: 12,
        }}
      >
        404
      </div>
      <h1
        style={{
          margin: '0 0 8px',
          fontSize: '1.3rem',
          fontWeight: 800,
          color: '#0f172a',
        }}
      >
        Сілтеме жарамсыз
      </h1>
      <p
        style={{
          margin: 0,
          fontSize: '0.92rem',
          color: '#64748b',
          lineHeight: 1.5,
        }}
      >
        Сұралған бет табылмады. Тест сілтемесінің толық әрі дұрыс екенін тексеріңіз.
      </p>
    </div>
  </div>
);

const App: React.FC = () => {
  if (import.meta.env.VITE_APP_MODE === 'public') {
    return (
      <Router>
        <Routes>
          <Route path="/q/:shareCode" element={<PublicQuiz />} />
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </Router>
    );
  }

  return (
    <Router>
      <Suspense fallback={null}>
        <Routes>
          <Route path="/q/:shareCode" element={<PublicQuiz />} />

          <Route element={<AdminGuard />}>
            <Route path="/" element={<Home />} />
            <Route path="/shared-tests" element={<SharedTests />} />
            <Route path="/results" element={<Results />} />
            <Route path="/settings" element={<Settings />} />
            <Route path="/upload" element={<UploadTest />} />
            <Route path="/create" element={<UploadTest />} />
            <Route path="/edit/:id" element={<EditTest />} />
            <Route path="/flashcards/:id" element={<Flashcards />} />
            <Route path="/tickets/:id" element={<Tickets />} />
            <Route path="/quiz/:id" element={<Quiz />} />
            <Route path="/result/:resultId" element={<Result />} />
          </Route>

          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </Suspense>
    </Router>
  );
};

export default App;
