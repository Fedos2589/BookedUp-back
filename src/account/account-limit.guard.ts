import { type CanActivate, type ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { getStorageToken, hours, ThrottlerException, type ThrottlerStorage } from '@nestjs/throttler';

import type { AuthUser } from '../auth/auth-types.js';

// One count per account, whatever address it asks from, for what checks its password or mails its address: a stolen
// session must not buy unlimited guesses by changing IPs. A guard of the route, not a throttler of AppModule: those
// run before the sign-in guard and do not know the user. The routes keep their per-IP limits.
@Injectable()
export class AccountLimitGuard implements CanActivate {
  constructor(@Inject(getStorageToken()) private readonly storage: ThrottlerStorage) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // Set by the sign-in guard, which ran before. `AuthenticationContext` is still empty in guards.
    const { id } = context.switchToHttp().getRequest<{ user: AuthUser }>().user;
    const { isBlocked } = await this.storage.increment(`account:${id}`, hours(1), 20, hours(1), 'account-changes');
    if (isBlocked) throw new ThrottlerException();
    return true;
  }
}
