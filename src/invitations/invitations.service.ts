import { termsAcceptance } from '../account/terms.js';
import { toUser, userSelect } from '../account/user.schema.js';
import { PasswordHasher } from '@nestjs/authentication';
import { AuthorizationService } from '@nestjs/authorization';
import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { AuthUser } from '../auth/auth-types.js';
import { BusinessPolicy } from '../business/business.policy.js';
import { businessSelect, type MemberBusiness } from '../business/business.schema.js';
import type { Env } from '../config/env.js';
import type { Prisma } from '../generated/prisma/client.js';
import { assignableRoleSchema } from '../members/members.schema.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { violatedUniqueConstraint } from '../prisma/unique-violation.js';
import { hashRandomToken, newRandomToken } from '../common/random-token.js';
import { invitationLink } from './invitation-token.js';
import type {
  CreatedInvitation,
  CreateInvitationInput,
  InvitationPreview,
  InvitationSignUpConflict,
  InvitationSignUpInput,
  InvitationSignUpResult,
  InvitationView,
} from './invitations.schema.js';

type Tx = Prisma.TransactionClient;

// The link is used up, revoked, expired or never existed: one answer for all, like a wrong token.
class InvitationGone extends NotFoundException {
  constructor() {
    super('This invitation is no longer valid');
  }
}

const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const invitationSelect = {
  id: true,
  role: true,
  note: true,
  staffId: true,
  expiresAt: true,
  createdAt: true,
  invitedBy: { select: { name: true } },
} as const;

type InvitationRow = Prisma.InvitationGetPayload<{ select: typeof invitationSelect }>;

// The role is parsed, not cast: the database's CHECK keeps OWNER out, and this says so to the types.
const toView = ({ invitedBy, expiresAt, createdAt, role, ...rest }: InvitationRow): InvitationView => ({
  ...rest,
  role: assignableRoleSchema.parse(role),
  invitedBy: invitedBy?.name ?? null,
  expiresAt: expiresAt.toISOString(),
  createdAt: createdAt.toISOString(),
});

// Still good: neither accepted nor revoked, and not expired at `now`.
export const pendingAt = (now: Date) => ({ acceptedAt: null, revokedAt: null, expiresAt: { gt: now } });

@Injectable()
export class InvitationsService {
  private readonly logger = new Logger(InvitationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly authorization: AuthorizationService,
    private readonly config: ConfigService<Env, true>,
    private readonly hasher: PasswordHasher,
  ) {}

  // The link is in the answer: no email is sent yet (E3 decision), so the inviter passes it on.
  // Outside production it is logged too, to pick up while developing.
  async create(actor: AuthUser, businessId: string, input: CreateInvitationInput): Promise<CreatedInvitation> {
    await this.authorization.authorize(BusinessPolicy, 'manageRole', actor, businessId, input.role);
    if (input.staffId) await this.assertFreeSchedule(businessId, input.staffId);

    const token = newRandomToken();
    const invitation = toView(
      await this.prisma.invitation.create({
        data: {
          businessId,
          ...input,
          invitedById: actor.id,
          tokenHash: hashRandomToken(token),
          expiresAt: new Date(Date.now() + INVITATION_TTL_MS),
        },
        select: invitationSelect,
      }),
    );
    const link = invitationLink(this.config.get('APP_URL', { infer: true }), token);
    // The link is a live key for a week: in production only its id goes to the log.
    const logged = { businessId, invitationId: invitation.id };
    this.logger.log(
      this.config.get('NODE_ENV', { infer: true }) === 'production' ? logged : { ...logged, link },
      'Invitation created',
    );
    return { invitation, link };
  }

  async listPending(businessId: string): Promise<InvitationView[]> {
    const invitations = await this.prisma.invitation.findMany({
      where: { businessId, ...pendingAt(new Date()) },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: invitationSelect,
    });
    return invitations.map(toView);
  }

  // Idempotent: an invitation already revoked (or expired) answers the same. One already
  // accepted is a member now: removing them is DELETE /members/:userId.
  async revoke(actor: AuthUser, businessId: string, invitationId: string): Promise<void> {
    const invitation = await this.prisma.invitation.findFirst({
      where: { id: invitationId, businessId },
      select: { role: true },
    });
    if (!invitation) throw new NotFoundException();
    await this.authorization.authorize(BusinessPolicy, 'manageRole', actor, businessId, invitation.role);

    const { count } = await this.prisma.invitation.updateMany({
      where: { id: invitationId, businessId, acceptedAt: null, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (count > 0) return;
    const { acceptedAt } = await this.prisma.invitation.findUniqueOrThrow({
      where: { id: invitationId },
      select: { acceptedAt: true },
    });
    if (acceptedAt) throw new ConflictException('This invitation is already accepted');
  }

  // Checked here for a clear 400. Accepting links the schedule only while it has no account,
  // so a schedule taken in between fails there, not silently here.
  private async assertFreeSchedule(businessId: string, staffId: string): Promise<void> {
    const free = await this.prisma.staff.count({ where: { id: staffId, businessId, userId: null, archivedAt: null } });
    if (!free) throw new BadRequestException(['staffId: Not a schedule without an account in this business']);
  }

  async preview(token: string): Promise<InvitationPreview> {
    const invitation = await this.prisma.invitation.findFirst({
      where: { tokenHash: hashRandomToken(token), ...pendingAt(new Date()) },
      select: { role: true, business: { select: { name: true } }, invitedBy: { select: { name: true } } },
    });
    if (!invitation) throw new InvitationGone();
    return {
      businessName: invitation.business.name,
      role: assignableRoleSchema.parse(invitation.role),
      invitedBy: invitation.invitedBy?.name ?? null,
    };
  }

  async accept(token: string, userId: string): Promise<MemberBusiness> {
    return this.prisma.$transaction((tx) => this.join(tx, hashRandomToken(token), userId));
  }

  // The account and the membership in one transaction: a link that doesn't work leaves no
  // account behind, and a taken email leaves the link good. Signing in is the caller's, after.
  // A dead link is refused before the slow password hash, so made-up tokens cost one lookup.
  // That check is only for cost: the conditional update in join() still decides.
  async signUp(
    token: string,
    { email, password, name, locale, termsVersion }: InvitationSignUpInput,
  ): Promise<InvitationSignUpResult> {
    const tokenHash = hashRandomToken(token);
    const live = await this.prisma.invitation.count({ where: { tokenHash, ...pendingAt(new Date()) } });
    if (!live) throw new InvitationGone();
    const passwordHash = await this.hasher.hash(password);
    return this.prisma.$transaction(async (tx) => {
      const user = await tx.user
        .create({
          data: { email, name, locale, ...termsAcceptance(termsVersion), passwordLogin: { create: { passwordHash } } },
          select: userSelect,
        })
        .catch((error: unknown) => {
          if (violatedUniqueConstraint(error) !== 'users_email_key') throw error;
          const body: InvitationSignUpConflict = {
            statusCode: 409,
            error: 'Conflict',
            code: 'conflict',
            message: 'This email is already registered',
            field: 'email',
          };
          throw new ConflictException(body);
        });
      return {
        user: toUser(user),
        business: await this.join(tx, tokenHash, user.id),
      };
    });
  }

  // Spends the invitation and makes the user a member, linking the offered schedule. Inside the
  // caller's transaction: any refusal below rolls the spending back, so the link stays good.
  // Spending is a conditional update, so of two simultaneous accepts one finds it pending.
  private async join(tx: Tx, tokenHash: string, userId: string): Promise<MemberBusiness> {
    const now = new Date();
    const [invitation] = await tx.invitation.updateManyAndReturn({
      where: { tokenHash, ...pendingAt(now) },
      data: { acceptedAt: now },
      select: { businessId: true, role: true, staffId: true },
    });
    if (!invitation) throw new InvitationGone();
    const { businessId, role, staffId } = invitation;

    await tx.membership.create({ data: { businessId, userId, role } }).catch((error: unknown) => {
      if (violatedUniqueConstraint(error) === 'memberships_user_id_business_id_key')
        throw new ConflictException('Already a member of this business');
      throw error;
    });
    if (staffId) {
      const { count } = await tx.staff.updateMany({
        where: { id: staffId, businessId, userId: null, archivedAt: null },
        data: { userId },
      });
      if (count === 0) throw new ConflictException('The offered schedule is no longer free; ask for a new invitation');
      // The other links to this schedule can only fail now: revoked, so the pending list stays true.
      await tx.invitation.updateMany({
        where: { businessId, staffId, acceptedAt: null, revokedAt: null },
        data: { revokedAt: now },
      });
    }
    const business = await tx.business.findUniqueOrThrow({ where: { id: businessId }, select: businessSelect });
    return { ...business, role };
  }
}
