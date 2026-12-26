import { CanActivate, ExecutionContext, Injectable, UnauthorizedException, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../prisma/prisma.service';
import { IS_PUBLIC } from './public.decorator';

// One global guard: (1) lets @Public routes through, (2) verifies the Bearer JWT and attaches
// req.user, (3) when the route carries a :workspaceId, requires the user to be a member of it.
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()]);
    if (isPublic) return true;

    const req = ctx.switchToHttp().getRequest();
    const header: string = req.headers['authorization'] || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) throw new UnauthorizedException('missing bearer token');

    let payload: any;
    try { payload = await this.jwt.verifyAsync(token); }
    catch { throw new UnauthorizedException('invalid or expired token'); }
    req.user = { userId: payload.sub, email: payload.email };

    const workspaceId: string | undefined = req.params?.workspaceId;
    if (workspaceId) {
      const member = await this.prisma.member.findUnique({
        where: { workspaceId_userId: { workspaceId, userId: payload.sub } },
      });
      if (!member) throw new ForbiddenException('not a member of this workspace');
    }
    return true;
  }
}
