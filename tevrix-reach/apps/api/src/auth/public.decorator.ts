import { SetMetadata } from '@nestjs/common';
// Mark a route as open (no JWT, no membership check): health, auth, webhooks, unsubscribe.
export const IS_PUBLIC = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC, true);
