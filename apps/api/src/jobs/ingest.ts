import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { CORE_MODULES } from '../modules';
import { runPipeline } from './pipeline';

@Module({ imports: CORE_MODULES })
class JobModule {}

async function main() {
  const app = await NestFactory.createApplicationContext(JobModule, { logger: ['error', 'warn', 'log'] });
  try {
    await runPipeline(app);
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
