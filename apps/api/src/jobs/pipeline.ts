import { INestApplicationContext, Logger } from '@nestjs/common';
import { ExtractionService } from '../ai/extraction.service';
import { AuditService } from '../audit/audit.service';
import { DatabaseService } from '../database/database.service';
import { IngestionService } from '../ingestion/ingestion.service';

/**
 * Batch pipeline (Cloud Run Job in production): ingest -> audit only the
 * contracts that changed -> incremental AI extraction of new documents.
 * AI failures are recorded per document and never abort the financial steps.
 */
export async function runPipeline(app: INestApplicationContext, options: { auditAll?: boolean } = {}) {
  const logger = new Logger('Pipeline');
  const report = await app.get(IngestionService).run();
  logger.log(`Ingestion ${report.runId}: ${JSON.stringify(report.stats)}`);

  const audit = app.get(AuditService);
  const targets = options.auditAll
    ? (await app.get(DatabaseService).query<{ id: string }>('SELECT id FROM core.contracts ORDER BY source_code')).map((r) => r.id)
    : report.changedContractIds;
  for (const id of targets) await audit.runForContract(id, `pipeline:${report.runId}`);
  logger.log(`Audited ${targets.length} contract(s)`);

  const processed = await app.get(ExtractionService).extractAllPending();
  logger.log(`AI extraction processed ${processed} new document(s); proposals await human review`);
  return { ingestion: report, audited: targets.length, extracted: processed };
}
