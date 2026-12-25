import { type Socket } from 'socket.io';

import { sanitizeLogUrl } from '@/logging/request-log-context.js';

export function getSocketLogMetadata(socket: Socket) {
  return {
    id: socket.id,
    namespace: socket.nsp?.name,
    path: sanitizeLogUrl(socket.handshake?.url),
    address: socket.handshake?.address,
    origin: socket.handshake?.headers?.origin,
    referer: socket.handshake?.headers?.referer,
    userAgent: socket.handshake?.headers?.['user-agent'],
    transport: socket.conn?.transport?.name,
  };
}
