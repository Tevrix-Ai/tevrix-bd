import { ConfigService } from '@nestjs/config';

// Signing secrets. A missing or example value works locally, but in production it would let anyone forge
// sign-ins or unsubscribe links, so the API refuses to run with one.
export function secretFrom(config: ConfigService, name: 'JWT_SECRET' | 'UNSUBSCRIBE_SECRET'): string {
  const value = config.get<string>(name);
  if (value && !value.startsWith('change-me')) return value;
  if (process.env.NODE_ENV === 'production') throw new Error(`${name} must be set to a real secret`);
  return value || `dev-only-${name}`;
}
