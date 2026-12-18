import { Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import { DatabaseService, Queryable } from '../database/database.service';
import { money, toCurrencyString } from '../shared/money';

export interface LedgerEntryView {
  id: string;
  movementId: string;
  miroDocument: string;
  movementType: string;
  bulletinRef: string | null;
  issueDate: string;
  amount: string;
  consumedAfter: string;
  postedAt: string;
}

/**
 * Financial consumption is an append-only ledger. The per-contract balance row
 * is the serialisation point: every posting happens while holding
 * `SELECT ... FOR UPDATE` on it, inside the caller's transaction.
 */
@Injectable()
export class LedgerService {
  constructor(private readonly db: DatabaseService) {}

  async ensureAndLock(client: Queryable, contractId: string): Promise<Decimal> {
    await client.query('INSERT INTO core.contract_balances (contract_id) VALUES ($1) ON CONFLICT DO NOTHING', [contractId]);
    const { rows } = await client.query<{ consumed_amount: string }>(
      'SELECT consumed_amount FROM core.contract_balances WHERE contract_id = $1 FOR UPDATE',
      [contractId],
    );
    return money(rows[0]!.consumed_amount);
  }

  /** Caller must hold the lock from ensureAndLock in the same transaction. */
  async post(client: Queryable, contractId: string, movementId: string, signedAmount: Decimal): Promise<Decimal> {
    const amount = toCurrencyString(signedAmount);
    const { rows } = await client.query<{ consumed_amount: string }>(
      `UPDATE core.contract_balances
          SET consumed_amount = consumed_amount + $2::numeric, entry_count = entry_count + 1, updated_at = now()
        WHERE contract_id = $1 RETURNING consumed_amount`,
      [contractId, amount],
    );
    const consumed = rows[0]!.consumed_amount;
    await client.query(
      'INSERT INTO core.ledger_entries (contract_id, invoice_movement_id, amount, consumed_after) VALUES ($1, $2, $3, $4)',
      [contractId, movementId, amount, consumed],
    );
    return money(consumed);
  }

  async consumed(contractId: string): Promise<{ consumed: string; entryCount: number }> {
    const rows = await this.db.query<{ consumed_amount: string; entry_count: number }>(
      'SELECT consumed_amount, entry_count FROM core.contract_balances WHERE contract_id = $1',
      [contractId],
    );
    return { consumed: rows[0]?.consumed_amount ?? '0.00', entryCount: rows[0]?.entry_count ?? 0 };
  }

  async entries(contractId: string): Promise<LedgerEntryView[]> {
    const rows = await this.db.query<{
      id: string; movement_id: string; miro_document: string; movement_type: string; bulletin_ref: string | null;
      issue_date: string; amount: string; consumed_after: string; posted_at: Date;
    }>(
      `SELECT l.id, l.invoice_movement_id AS movement_id, m.miro_document, m.movement_type, m.bulletin_ref, m.issue_date,
              l.amount, l.consumed_after, l.posted_at
         FROM core.ledger_entries l JOIN core.invoice_movements m ON m.id = l.invoice_movement_id
        WHERE l.contract_id = $1 ORDER BY l.id`,
      [contractId],
    );
    return rows.map((r) => ({
      id: r.id, movementId: r.movement_id, miroDocument: r.miro_document, movementType: r.movement_type,
      bulletinRef: r.bulletin_ref, issueDate: r.issue_date, amount: r.amount, consumedAfter: r.consumed_after,
      postedAt: r.posted_at.toISOString(),
    }));
  }
}
