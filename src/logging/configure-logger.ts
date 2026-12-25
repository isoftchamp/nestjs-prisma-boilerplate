import { type INestApplication } from '@nestjs/common';

import { type Configuration } from '@/config/configuration.js';
import { LoggerType } from '@/config/environment.js';
import { RuntimeLifecycleService } from '@/redis/redis-resources.service.js';

import { type WinstonLoggerOptions, getWinstonLogger } from './logger.factory.js';

export function configureAppLogger(
  app: INestApplication,
  config: Configuration,
  options: { defaultContext: string; runtime: 'web' | 'worker' },
): void {
  const { app: appConfig, logging } = config;
  if (logging.type !== LoggerType.Winston) {
    return;
  }

  const loggerOptions: WinstonLoggerOptions = {
    maxFiles: logging.maxFiles,
    datePattern: 'YYYY-MM-DD',
    defaultContext: options.defaultContext,
    logLevel: logging.level,
    dbUrl: logging.databaseUrl,
    dbCollectionSuffix: options.runtime,
    appEnv: appConfig.environment,
    runtime: options.runtime,
    podName: logging.podName,
    podNamespace: logging.podNamespace,
    nodeName: logging.nodeName,
  };

  const winstonLogger = getWinstonLogger(loggerOptions);
  app.get(RuntimeLifecycleService).setLogger(winstonLogger);
  app.useLogger(winstonLogger);
}
