export type Role = 'AUDITOR' | 'LEGAL_REVIEWER' | 'VIEWER';

export interface AuthenticatedUser {
  id: string;
  email: string;
  displayName: string;
  role: Role;
  regionalCode: string;
}

export interface JwtPayload {
  sub: string;
  email: string;
  name: string;
  role: Role;
  regional: string;
}
