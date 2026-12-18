import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { APP_ENV, AppEnv } from './config/env';

export function configureApp(app: INestApplication, env: AppEnv): void {
  app.enableCors({ origin: env.CORS_ORIGIN.split(','), exposedHeaders: ['x-correlation-id'] });
  app.enableShutdownHooks();
  const config = new DocumentBuilder()
    .setTitle('Contract Guard API')
    .setDescription('Auditoria contratual determinística com IA governada por revisão humana.')
    .setVersion('1.0')
    .addBearerAuth()
    .build();
  SwaggerModule.setup('docs', app, SwaggerModule.createDocument(app, config));
}

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  app.useLogger(app.get(Logger));
  const env = app.get<AppEnv>(APP_ENV);
  configureApp(app, env);
  await app.listen(env.PORT, '0.0.0.0');
}

if (require.main === module) {
  void bootstrap();
}
