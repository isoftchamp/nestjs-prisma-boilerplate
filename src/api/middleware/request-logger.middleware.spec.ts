import { type Logger } from '@nestjs/common';
import { type Request, type Response } from 'express';
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';

import { LOGGER_CONTEXT } from '@/logging/logger.constants.js';

import { RequestLoggerMiddleware } from './request-logger.middleware.js';

describe('RequestLoggerMiddleware', () => {
  it('captures userId attached after middleware runs (e.g., by auth guards)', () => {
    const logger = {
      log: vi.fn(),
      error: vi.fn(),
    } as unknown as Logger;

    const middleware = new RequestLoggerMiddleware(logger);
    const req = {
      method: 'GET',
      originalUrl: '/api/profile?tab=1',
      ip: '127.0.0.1',
      headers: { 'x-request-id': 'req-123' },
    } as unknown as Request;
    const res = Object.assign(new EventEmitter(), {
      statusCode: 200,
      locals: {},
    }) as unknown as Response;

    middleware.use(req, res, () => {
      (req as Request & { user?: { id: string } }).user = { id: 'user-42' };
      res.emit('finish');
    });

    expect(logger.log).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: 'req-123',
        userId: 'user-42',
        message: '[GET] /api/profile - 200',
      }),
      LOGGER_CONTEXT.WEB,
    );
  });
});
