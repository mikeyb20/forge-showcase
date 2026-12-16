export interface Invite {
  id: number;
  code: string;
  createdBy: number;
  createdByName: string | null;
  usedBy: number | null;
  usedByName: string | null;
  createdAt: string;
  expiresAt: string | null;
}

export interface CreateInviteRequest {
  expiresInHours?: number;
}

export interface CreateInviteResponse {
  id: number;
  code: string;
  createdAt: string;
  expiresAt: string | null;
}
