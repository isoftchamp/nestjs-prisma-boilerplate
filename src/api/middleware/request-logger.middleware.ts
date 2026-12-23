import { Injectable, Logger, NestMiddleware } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';

import { InternalUrl } from '@/health/health.constants.js';
import { LOGGER_CONTEXT } from '@/logging/logger.constants.js';
import {
  createRequestLogContext,
  runWithRequestLogContext,
  sanitizeLogUrl,
} from '@/logging/request-log-context.js';

@Injectable()
export class RequestLoggerMiddleware implements NestMiddleware {
  constructor(private readonly logger: Logger) {}

  use(req: Request, res: Response, next: NextFunction) {
    const requestContext = createRequestLogContext(req);
    const getCommon = () => ({
      requestId: requestContext.requestId,
      request: requestContext.request,
      userId: requestContext.getUserId?.(),
      host: req.ip,
      origin: req.headers.origin,
      userAgent: req.headers['user-agent'],
    });

    res.on('error', (err) => {
      this.logger.error(
        {
          message: `[${req.method}] ${sanitizeLogUrl(req.originalUrl || req.url)} - ${err.name}`,
          ...getCommon(),
        },
        err,
        LOGGER_CONTEXT.WEB,
      );
    });

    res.on('finish', () => {
      const statusCode: number = res.statusCode;
      if (statusCode >= 400) {
        if (res.locals.exceptionLogged) {
          return;
        }

        this.logger.error(
          {
            message: `[${req.method}] ${sanitizeLogUrl(req.originalUrl || req.url)} - ${statusCode}`,
            ...getCommon(),
          },
          '',
          LOGGER_CONTEXT.WEB,
        );
      } else {
        const path = sanitizeLogUrl(req.originalUrl || req.url) ?? '';
        const isHealthCheck =
          path === InternalUrl.HEALTH_CHECK || path.startsWith(`${InternalUrl.HEALTH_CHECK}/`);
        if (!isHealthCheck) {
          this.logger.log(
            {
              message: `[${req.method}] ${path} - ${statusCode}`,
              ...getCommon(),
            },
            LOGGER_CONTEXT.WEB,
          );
        }
      }
    });

    runWithRequestLogContext(requestContext, next);
  }
}
