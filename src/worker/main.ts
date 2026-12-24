import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import 'reflect-metadata';
import 'winston-daily-rotate-file';

import { type Configuration, configuration } from '@/config/configuration.js';
import { configureAppLogger } from '@/logging/configure-logger.js';

import { WorkerModule } from './worker.module.js';

async function bootstrap() {
  const worker = await NestFactory.create(WorkerModule);
  worker.enableShutdownHooks();

  const config = worker.get<Configuration>(configuration.KEY);
  const { app } = config;

  configureAppLogger(worker, config, { defaultContext: 'Worker', runtime: 'worker' });

  await worker.listen(app.workerPort);

  const logger = new Logger();
  logger.log(`Worker is running on: ${await worker.getUrl()}`);
}

bootstrap();
