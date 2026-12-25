import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';

import { CoreModule } from '@/core.module.js';
import { PrismaService } from '@/data-access/prisma.service.js';

import { AuthModule } from './auth.module.js';
import { AuthService } from './auth.service.js';
import { hashPassword } from './password.helper.js';

describe('AuthService', () => {
  let service: AuthService;
  let jwtService: JwtService;
  const prismaMock = {
    user: {
      findFirst: vi.fn(),
      create: vi.fn(),
      delete: vi.fn(),
    },
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      imports: [CoreModule, AuthModule],
    })
      .overrideProvider(PrismaService)
      .useValue(prismaMock)
      .compile();

    service = module.get<AuthService>(AuthService);
    jwtService = module.get(JwtService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('validates user credentials using Argon2id and strips sensitive fields', async () => {
    const passwordHash = await hashPassword('hello');
    prismaMock.user.findFirst.mockResolvedValue({
      id: '0195b6e8-0000-7000-8000-000000000001',
      email: 'hello@hello.com',
      emailEncrypted: 'enc:v1.stub',
      emailHash: 'hash-stub',
      password: passwordHash,
      name: 'Hello',
      gender: null,
    });

    const authenticated = await service.validateUser({
      email: 'hello@hello.com',
      password: 'hello',
    });
    expect(authenticated).toEqual({
      id: '0195b6e8-0000-7000-8000-000000000001',
      email: 'hello@hello.com',
      name: 'Hello',
      gender: null,
    });
    expect(await service.validateUser({ email: 'hello@hello.com', password: 'wrong' })).toBeNull();
  });

  it('hashes passwords on saveUser without mutating caller input', async () => {
    const input = { email: 'new@hello.com', password: 'plain-password', name: 'New' };
    prismaMock.user.create.mockImplementation(async ({ data }) => ({
      id: '0195b6e8-0000-7000-8000-000000000002',
      emailEncrypted: null,
      emailHash: null,
      gender: null,
      ...data,
    }));

    const created = await service.saveUser(input);
    expect(input.password).toBe('plain-password');
    expect(created.password).toMatch(/^\$argon2id\$v=19\$/);
  });

  it('strips password, emailEncrypted, and emailHash in findAuthenticatedUserByEmail', async () => {
    prismaMock.user.findFirst.mockResolvedValue({
      id: '0195b6e8-0000-7000-8000-000000000001',
      email: 'hello@hello.com',
      emailEncrypted: 'enc:v1.stub',
      emailHash: 'hash-stub',
      password: 'hashed-password',
      name: 'Hello',
      gender: null,
    });

    const user = await service.findAuthenticatedUserByEmail('hello@hello.com');
    expect(user).not.toHaveProperty('password');
    expect(user).not.toHaveProperty('emailEncrypted');
    expect(user).not.toHaveProperty('emailHash');
    expect(user?.email).toBe('hello@hello.com');
  });

  it('should be able to login', async () => {
    const payload = await service.login({
      id: '0195b6e8-0000-7000-8000-000000000001',
      email: 'hello@hello.com',
    });
    expect(payload.token).toBeDefined();
    expect(jwtService.decode(payload.token).email).toEqual('hello@hello.com');
  });
});
