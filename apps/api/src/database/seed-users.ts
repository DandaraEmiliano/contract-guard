import { hashPassword } from '../auth/password';
import { Role } from '../auth/auth.types';
import { Queryable } from './database.service';

export const SEED_USERS: { email: string; displayName: string; role: Role; regionalCode: string }[] = [
  { email: 'ana.auditora@sul.local', displayName: 'Ana (Auditora SUL)', role: 'AUDITOR', regionalCode: 'SUL' },
  { email: 'carlos.juridico@sul.local', displayName: 'Carlos (Jurídico SUL)', role: 'LEGAL_REVIEWER', regionalCode: 'SUL' },
  { email: 'vera.leitura@sul.local', displayName: 'Vera (Leitura SUL)', role: 'VIEWER', regionalCode: 'SUL' },
  { email: 'bruno.auditor@sudeste.local', displayName: 'Bruno (Auditor SUDESTE)', role: 'AUDITOR', regionalCode: 'SUDESTE' },
  { email: 'diana.juridico@sudeste.local', displayName: 'Diana (Jurídico SUDESTE)', role: 'LEGAL_REVIEWER', regionalCode: 'SUDESTE' },
];

/** Local/demo users only. The password comes from SEED_USER_PASSWORD; production uses an IdP (see ARCHITECTURE.md). */
export async function seedUsers(db: Queryable, password: string): Promise<void> {
  for (const u of SEED_USERS) {
    await db.query(
      `INSERT INTO core.users (email, display_name, password_hash, role, regional_code) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (email) DO UPDATE SET display_name = EXCLUDED.display_name, role = EXCLUDED.role, regional_code = EXCLUDED.regional_code`,
      [u.email, u.displayName, await hashPassword(password), u.role, u.regionalCode],
    );
  }
}
