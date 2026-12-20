import { api } from './api';
import type { TicketItem, TicketUploadResponse } from '../types';

export const ticketService = {
  uploadTicketsDocx: (
    file: File,
    title?: string,
    signal?: AbortSignal
  ): Promise<TicketUploadResponse> => {
    const formData = new FormData();
    formData.append('file', file);
    if (title && title.trim()) {
      formData.append('title', title.trim());
    }
    return api.post<TicketUploadResponse>('/tickets/upload', formData, { signal });
  },

  getTickets: (deckId: string, signal?: AbortSignal): Promise<TicketItem[]> =>
    api.get<TicketItem[]>(`/tickets/${deckId}`, { signal }),
};
