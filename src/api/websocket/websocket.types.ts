import { Socket as IOSocket } from 'socket.io';

import { type AuthenticatedUser } from '@/domain/auth/auth.types.js';

export class Socket extends IOSocket {
  user?: AuthenticatedUser;
  sessionId?: string;
  roomType?: string;
  roomId?: string;
  room?: string;
}
