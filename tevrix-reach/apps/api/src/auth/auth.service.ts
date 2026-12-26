import { Injectable, ConflictException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../prisma/prisma.service';
import { normalizeEmail } from '@tevrix/outreach-core';

@Injectable()
export class AuthService {
  constructor(private readonly prisma: PrismaService, private readonly jwt: JwtService) {}

  private async issue(user: { id: string; email: string }) {
    const token = await this.jwt.signAsync({ sub: user.id, email: user.email });
    return { token, user: { id: user.id, email: user.email } };
  }

  async register(email: string, password: string, name?: string) {
    const e = normalizeEmail(email);
    const existing = await this.prisma.user.findUnique({ where: { email: e } });
    if (existing) throw new ConflictException('email already registered');
    const passwordHash = await bcrypt.hash(password, 10);
    const user = await this.prisma.user.create({ data: { email: e, name, passwordHash } });
    return this.issue(user);
  }

  async login(email: string, password: string) {
    const e = normalizeEmail(email);
    const user = await this.prisma.user.findUnique({ where: { email: e } });
    // Always run a compare to avoid leaking which emails exist via timing.
    const ok = await bcrypt.compare(password, user?.passwordHash || '$2a$10$invalidinvalidinvalidinvalidinvalidinvalidinv');
    if (!user || !user.passwordHash || !ok) throw new UnauthorizedException('invalid credentials');
    return this.issue(user);
  }

  async me(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, name: true },
    });
    if (!user) throw new UnauthorizedException();
    return user;
  }
}
