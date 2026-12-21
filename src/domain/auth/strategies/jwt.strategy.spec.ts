import { type Configuration } from '@/config/configuration.js';

import { type AuthService } from '../auth.service.js';
import { JwtStrategy } from './jwt.strategy.js';

describe('JwtStrategy', () => {
  it('returns the sanitized authenticated user and supports Object.create(strategy)', async () => {
    const findAuthenticatedUserByEmail = vi.fn().mockResolvedValue({
      id: '0195b6e8-0000-7000-8000-000000000001',
      email: 'user@example.com',
      name: 'User',
      gender: null,
    });
    const strategy = new JwtStrategy(
      { findAuthenticatedUserByEmail } as unknown as AuthService,
      { auth: { user: { secret: 'test-secret' } } } as Configuration,
    );

    const cloned = Object.create(strategy) as JwtStrategy;
    const result = await cloned.validate({ email: 'user@example.com' });

    expect(findAuthenticatedUserByEmail).toHaveBeenCalledWith('user@example.com');
    expect(result).not.toHaveProperty('password');
    expect(result?.email).toBe('user@example.com');
  });
});
