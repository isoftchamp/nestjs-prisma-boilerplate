import { ForbiddenException, Logger, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import cookieParser from 'cookie-parser';
import { json, urlencoded } from 'express';
import 'reflect-metadata';
import 'winston-daily-rotate-file';

import { type Configuration, configuration } from '@/config/configuration.js';
import { LoggerType } from '@/config/environment.js';
import { type WinstonLoggerOptions, getWinstonLogger } from '@/logging/logger.factory.js';
import { RuntimeLifecycleService } from '@/redis/redis-resources.service.js';

import { ApiModule } from './api.module.js';
import { AllExceptionFilter } from './filters/http-exception.filter.js';
import { setupSwagger } from './swagger.js';

async function bootstrap() {
  const web = await NestFactory.create(ApiModule);
  web.enableShutdownHooks();

  const config = web.get<Configuration>(configuration.KEY);
  const { app, logging } = config;
  const logger = web.get(Logger);

  if (logging.type === LoggerType.Winston) {
    const maxFiles = logging.maxFiles;
    const datePattern = 'YYYY-MM-DD';
    const logLevel = logging.level;
    const dbUrl = logging.databaseUrl;
    const appEnv = app.environment;
    const loggerOptions: WinstonLoggerOptions = {
      maxFiles,
      datePattern,
      defaultContext: 'App',
      logLevel,
      dbUrl,
      dbCollectionSuffix: 'web',
      appEnv,
      runtime: 'web',
      podName: logging.podName,
      podNamespace: logging.podNamespace,
      nodeName: logging.nodeName,
    };

    const winstonLogger = getWinstonLogger(loggerOptions);
    web.get(RuntimeLifecycleService).setLogger(winstonLogger);
    web.useLogger(winstonLogger);
  }

  web.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
    }),
  );

  // Configure body parser with size limit from environment
  const bodySize = app.bodySize;
  web.use(
    json({
      limit: bodySize,
      type: ['application/json', 'application/webhook+json'],
    }),
  );
  web.use(urlencoded({ limit: bodySize, extended: true }));
  web.use(cookieParser());

  web.useGlobalFilters(new AllExceptionFilter(app, logger));

  setupSwagger(web);

  if (app.allowedCors.length > 0) {
    web.enableCors({
      origin: (
        origin: string | undefined,
        callback: (error: Error | null, origin?: boolean | string) => void,
      ) => {
        if (!origin || app.allowedCors.includes(origin)) {
          callback(null, origin);
        } else {
          callback(new ForbiddenException(`Not allowed by CORS (${origin})`));
        }
      },
      credentials: true,
    });
  }

  await web.listen(app.apiPort);

  logger.log(`Application is running on: ${await web.getUrl()}`);
}

bootstrap();
