import type { components } from './generated/api';

export type Email = components['schemas']['Email'];
export type EmailListItem = components['schemas']['ListItem'];
export type EmailList = components['schemas']['List'];
export type Tag = components['schemas']['Tag'];

export interface ErrorResponse {
  statusCode: number | null;
  name: string;
  message: string;
}

export type Response<T> =
  | { data: T; error: null; headers: Record<string, string> }
  | { data: null; error: ErrorResponse; headers: Record<string, string> | null };

export interface SendEmailOptions {
  from: string;
  to: string | string[];
  subject: string;
  html?: string;
  text?: string;
  cc?: string | string[];
  bcc?: string | string[];
  replyTo?: string | string[];
  headers?: Record<string, string>;
  tags?: Tag[];
  attachments?: Attachment[];
}

export interface Attachment {
  filename: string;
  content: string | Uint8Array | ArrayBuffer;
  contentType?: string;
  contentId?: string;
}

export interface RequestOptions {
  idempotencyKey?: string;
}

export interface ListEmailsOptions {
  limit?: number;
  after?: string;
  before?: string;
}

export interface MailMeowOptions {
  /** Default: `MAILMEOW_BASE_URL`, then `https://api.mailmeow.dev`. */
  baseUrl?: string;
  fetch?: typeof fetch;
}
