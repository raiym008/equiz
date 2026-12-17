import { api } from './api';
import type {
  HeartbeatResponse,
  QuizAttemptOut,
  QuizSubmitPayload,
} from '../types';

export const resultService = {
  submitDeckQuiz: (
    deckId: string,
    payload: QuizSubmitPayload,
    signal?: AbortSignal
  ): Promise<QuizAttemptOut> => {
    const query = payload.attempt_id
      ? `?attempt_id=${encodeURIComponent(payload.attempt_id)}`
      : '';
    return api.post<QuizAttemptOut>(`/decks/${deckId}/quiz/submit${query}`, payload, {
      signal,
    });
  },

  submitPublicAttempt: (
    attemptId: string,
    token: string,
    payload: QuizSubmitPayload,
    signal?: AbortSignal
  ): Promise<QuizAttemptOut> =>
    api.post<QuizAttemptOut>(`/public/attempts/${attemptId}/submit`, payload, {
      headers: { 'X-Attempt-Token': token },
      signal,
    }),

  heartbeatPublicAttempt: (
    attemptId: string,
    token: string,
    signal?: AbortSignal
  ): Promise<HeartbeatResponse> =>
    api.post<HeartbeatResponse>(
      `/public/attempts/${attemptId}/heartbeat`,
      undefined,
      {
        headers: { 'X-Attempt-Token': token },
        signal,
      }
    ),

  stopAttempt: (
    attemptId: string,
    signal?: AbortSignal
  ): Promise<QuizAttemptOut> =>
    api.post<QuizAttemptOut>(`/results/${attemptId}/stop`, undefined, { signal }),

  listResults: (signal?: AbortSignal): Promise<QuizAttemptOut[]> =>
    api.get<QuizAttemptOut[]>('/results', { signal }),

  getResult: (resultId: string, signal?: AbortSignal): Promise<QuizAttemptOut> =>
    api.get<QuizAttemptOut>(`/results/${resultId}`, { signal }),

  getDeckResults: (deckId: string, signal?: AbortSignal): Promise<QuizAttemptOut[]> =>
    api.get<QuizAttemptOut[]>(`/decks/${deckId}/results`, { signal }),
};