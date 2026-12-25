import { BadRequestException, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Prisma, type User } from '@prisma/client';

import { PrismaService } from '@/data-access/prisma.service.js';

import { type AuthenticatedUser } from './auth.types.js';
import { hashPassword, verifyPassword } from './password.helper.js';

@Injectable()
export class AuthService {
  constructor(
    private readonly jwtService: JwtService,
    private prisma: PrismaService,
  ) {}

  toAuthenticatedUser(user: User): AuthenticatedUser {
    const {
      password: _password,
      emailEncrypted: _emailEncrypted,
      emailHash: _emailHash,
      ...authenticatedUser
    } = user;
    return authenticatedUser;
  }

  async validateUser({
    email,
    password,
  }: {
    email: string;
    password: string;
  }): Promise<AuthenticatedUser | null> {
    const user = await this.findUserByEmail(email);

    if (!user) {
      return null;
    }

    if (!(await verifyPassword(password, user.password))) {
      return null;
    }

    return this.toAuthenticatedUser(user);
  }

  async login(user: Pick<User, 'email' | 'id'>) {
    const payload = { email: user.email, sub: user.id };
    return {
      token: this.jwtService.sign(payload),
    };
  }

  async findUserByEmail(email: string): Promise<User | null> {
    return this.prisma.user.findFirst({
      where: { email },
    });
  }

  async findAuthenticatedUserByEmail(email: string): Promise<AuthenticatedUser | null> {
    const user = await this.findUserByEmail(email);
    return user ? this.toAuthenticatedUser(user) : null;
  }

  async deleteUser(id: string): Promise<void> {
    await this.prisma.user.delete({ where: { id } });
  }

  public async saveUser(data: Prisma.UserCreateInput): Promise<User> {
    const password = await hashPassword(data.password);
    try {
      return await this.prisma.user.create({
        data: {
          ...data,
          password,
        },
      });
    } catch (error: unknown) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new BadRequestException('Email already in use. Please try a different email.');
      }
      throw error;
    }
  }
}
