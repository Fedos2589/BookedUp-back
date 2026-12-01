import { CurrentUser } from '@nestjs/authentication';
import { Body, Controller, Get, Headers, Param, Patch, Post, Query, Res } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';

import type { AuthUser } from '../auth/auth-types.js';
import { MemberOfBusiness } from '../business/business.policy.js';
import { openApi, validationErrorSchema } from '../common/api-errors.js';
import { idempotencyKeyOf, RETRY_AFTER_SECONDS } from '../idempotency/idempotency-key.schema.js';
import {
  type AppointmentDto,
  type AppointmentInput,
  appointmentInput,
  appointmentsQuery,
  statusConflictSchema,
  statusInput,
  type StatusInput,
  type AppointmentsQuery,
  appointmentSchema,
  bookingConflictSchema,
  type MoveInput,
  moveConflictSchema,
  moveInput,
  walkInConflictSchema,
  walkInInput,
} from './appointments.schema.js';
import { AppointmentsService } from './appointments.service.js';

const uuid = { schema: z.uuid() };

// Bookings of the masters. Who may book whom follows the staff rules (StaffService.authorizeChangeOf):
// one's own master always, others' as roles.ts allows.
@ApiTags('appointments')
@MemberOfBusiness()
@ApiUnauthorizedResponse({ description: 'No live session' })
@ApiForbiddenResponse({
  description: 'Not a member of this business (or no such business), or the role may not book this master',
})
@ApiNotFoundResponse({ description: 'No such master, client or guardian in this business' })
@ApiTooManyRequestsResponse({ description: 'Too many requests; try again later' })
@Controller('businesses/:businessId/appointments')
export class AppointmentsController {
  constructor(private readonly appointments: AppointmentsService) {}

  @Post()
  @ApiCreatedResponse({ description: 'Booked', schema: openApi(appointmentSchema) })
  @ApiBadRequestResponse({ description: 'A field is invalid', schema: openApi(validationErrorSchema) })
  @ApiConflictResponse({
    description:
      "The time is not a free slot of the master (code notFree: not a slot at all, or taken) or the meeting has no seat left (code full); or the newClient cannot be made (code phoneTaken, with the holder's clientId, or notHolder)",
    schema: openApi(bookingConflictSchema),
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description:
      'Any string up to 255 characters, new for each booking the person means to make. A repeat with the same key and body (a double click, a retry after a lost response) gets the first answer and books nothing more; the same key with another body is 422. Kept for 24 hours.',
  })
  @ApiUnprocessableEntityResponse({
    description: 'This Idempotency-Key was already used with another body (code idempotencyKeyReused)',
  })
  async create(
    @CurrentUser() actor: AuthUser,
    @Param('businessId', uuid) businessId: string,
    @Body({ schema: appointmentInput }) body: AppointmentInput,
    @Headers('idempotency-key') rawKey: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AppointmentDto> {
    try {
      return await this.appointments.create(actor, businessId, body, new Date(), idempotencyKeyOf(rawKey));
    } catch (error) {
      // Only the controller can set a header on an error; the code is the service's.
      if ((error as { response?: { code?: string } }).response?.code === 'inProgress') {
        res.setHeader('Retry-After', RETRY_AFTER_SECONDS);
      }
      throw error;
    }
  }

  @Post('walk-ins')
  @ApiCreatedResponse({
    description: 'Added to the meeting as DONE, over its places if need be',
    schema: openApi(appointmentSchema),
  })
  @ApiBadRequestResponse({ description: 'A field is invalid', schema: openApi(validationErrorSchema) })
  @ApiConflictResponse({
    description:
      "Not a meeting of the master at this time (code notFree), or the meeting has not started yet (code notStarted: book a seat instead); or the newClient cannot be made (code phoneTaken, with the holder's clientId, or notHolder)",
    schema: openApi(walkInConflictSchema),
  })
  walkIn(
    @CurrentUser() actor: AuthUser,
    @Param('businessId', uuid) businessId: string,
    @Body({ schema: walkInInput }) body: AppointmentInput,
  ): Promise<AppointmentDto> {
    return this.appointments.walkIn(actor, businessId, body, new Date());
  }

  @Get()
  @ApiOkResponse({
    description: 'Bookings that start on these days of the business clock, by start; a master gets only their own',
    schema: openApi(z.array(appointmentSchema)),
  })
  @ApiBadRequestResponse({ description: 'A query field is invalid', schema: openApi(validationErrorSchema) })
  list(
    @CurrentUser() actor: AuthUser,
    @Param('businessId', uuid) businessId: string,
    @Query({ schema: appointmentsQuery }) query: AppointmentsQuery,
  ): Promise<AppointmentDto[]> {
    return this.appointments.list(actor, businessId, query);
  }

  @Patch(':appointmentId/status')
  @ApiNotFoundResponse({ description: 'No such booking in this business' })
  @ApiOkResponse({ description: 'The booking with its new status', schema: openApi(appointmentSchema) })
  @ApiBadRequestResponse({ description: 'A field is invalid', schema: openApi(validationErrorSchema) })
  @ApiConflictResponse({
    description:
      'Not an allowed move from the current status (code badTransition), or DONE / NO_SHOW before the booking starts (code notStarted)',
    schema: openApi(statusConflictSchema),
  })
  changeStatus(
    @CurrentUser() actor: AuthUser,
    @Param('businessId', uuid) businessId: string,
    @Param('appointmentId', uuid) appointmentId: string,
    @Body({ schema: statusInput }) body: StatusInput,
  ): Promise<AppointmentDto> {
    return this.appointments.changeStatus(actor, businessId, appointmentId, body, new Date());
  }

  @Patch(':appointmentId')
  @ApiNotFoundResponse({ description: 'No such booking in this business, or no such master' })
  @ApiOkResponse({ description: 'The booking in its new place', schema: openApi(appointmentSchema) })
  @ApiBadRequestResponse({ description: 'A field is invalid', schema: openApi(validationErrorSchema) })
  @ApiConflictResponse({
    description:
      'The new place is not a free slot (code notFree) or has no seat left (code full), or the booking is not BOOKED or CONFIRMED or has just been changed by someone else (code badTransition)',
    schema: openApi(moveConflictSchema),
  })
  move(
    @CurrentUser() actor: AuthUser,
    @Param('businessId', uuid) businessId: string,
    @Param('appointmentId', uuid) appointmentId: string,
    @Body({ schema: moveInput }) body: MoveInput,
  ): Promise<AppointmentDto> {
    return this.appointments.move(actor, businessId, appointmentId, body, new Date());
  }
}
