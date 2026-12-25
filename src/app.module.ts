import { AllExceptionsFilter } from './common/all-exceptions.filter.js';
import { AuthenticationModule } from '@nestjs/authentication';
import { AuthorizationModule } from '@nestjs/authorization';
import { BullModule } from '@nestjs/bullmq';
import { Logger, Module, StandardSchemaValidationPipe } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_PIPE } from '@nestjs/core';
import { minutes, ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { LoggerModule } from 'nestjs-pino';

import { AccountModule } from './account/account.module.js';
import { AppointmentsModule } from './appointments/appointments.module.js';
import { ClientsModule } from './clients/clients.module.js';
import { ClientSessionModule } from './client-session/client-session.module.js';
import { accountLimits } from './auth/account-limits.js';
import { AuthModule } from './auth/auth.module.js';
import { BillingModule } from './billing/billing.module.js';
import { BusinessModule } from './business/business.module.js';
import { appLink } from './common/app-link.js';
import { type Env, validateEnv } from './config/env.js';
import { loggerOptions } from './logging.js';
import { InvitationsModule } from './invitations/invitations.module.js';
import { MembersModule } from './members/members.module.js';
import { HealthModule } from './health/health.module.js';
import { AdminModule } from './admin/admin.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { PublicBookingModule } from './public-booking/public-booking.module.js';
import { ScheduleModule } from './schedule/schedule.module.js';
import { StaffModule } from './staff/staff.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    LoggerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        pinoHttp: loggerOptions(config.get('NODE_ENV', { infer: true })),
      }),
    }),
    // Shared Redis connection for the queues (`notifications`, see NotificationsModule). `ioredis` in package.json
    // is not imported anywhere: BullMQ 6 loads it itself and fails to connect without it.
    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        connection: { url: config.get('REDIS_URL', { infer: true }) },
      }),
    }),
    // Every route requires a signed-in user unless it is @Public(). Sessions live in
    // Postgres (PrismaSessionStore), behind an HttpOnly __Host-sid cookie (`sid` when
    // SESSION_COOKIE_SECURE=false, for plain-HTTP development from another host).
    AuthenticationModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => {
        const secure = config.get('SESSION_COOKIE_SECURE', { infer: true });
        // Production refuses `false` only by NODE_ENV: a dev .env copied to another deployment
        // should at least show up in its logs.
        if (!secure)
          new Logger('Session').warn('SESSION_COOKIE_SECURE=false: the session cookie is sent without Secure');
        return {
          session: {
            absoluteTtl: '30d', // signed out after 30 days, however active
            idleTtl: '7d', // or after a week without a request
            cookie: { secure },
          },
          // The letter's link: <APP_URL>/reset-password?token=… (the page asks for a new password and POSTs it).
          passwordReset: { url: appLink(config.get('APP_URL', { infer: true }), 'reset-password') },
          // And <APP_URL>/verify-email?token=…, confirmed the same way.
          emailVerification: { url: appLink(config.get('APP_URL', { infer: true }), 'verify-email') },
        };
      },
    }),
    // After AuthenticationModule: its guard sets the user this one checks. Denies every
    // handler that declares no check: @Can(...), @Can.Anyone() or @Public().
    AuthorizationModule.forRoot(),
    // Counted in process memory: fine for one instance; shared storage (Redis) comes
    // with the first deployment that runs several (E1).
    ThrottlerModule.forRoot([
      // Per IP address, on every route.
      { name: 'default', ttl: minutes(1), limit: 100 },
      // Per account, on routes marked @CountPerAccount() (sign-in).
      ...accountLimits,
    ]),
    PrismaModule,
    AuthModule,
    AccountModule,
    BusinessModule,
    StaffModule,
    ScheduleModule,
    AppointmentsModule,
    ClientsModule,
    MembersModule,
    InvitationsModule,
    PublicBookingModule,
    ClientSessionModule,
    NotificationsModule,
    BillingModule,
    AdminModule,
    HealthModule,
  ],
  providers: [
    // Request bodies and params are validated by the zod schemas on their decorators. Here,
    // not in main.ts, so every way of starting the app (tests included) gets it.
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
    { provide: APP_PIPE, useValue: new StandardSchemaValidationPipe() },
    // In the root module, so it runs before the authentication guard: guessed cookies count too.
    { provide: APP_GUARD, useClass: ThrottlerGuard },
  ],
})
export class AppModule {}
