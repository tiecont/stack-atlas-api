export interface ActiveSession {
  sessionId: string;
  accountId: string;
}

export interface SessionClientMetadata {
  userAgent?: string | null;
  ipAddress?: string | null;
}

export interface CreatedSession extends ActiveSession {
  token: string;
  expiresAt: string;
}
