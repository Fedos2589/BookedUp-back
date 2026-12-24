import { roleCan, roleManages } from './roles.js';

describe('what each role may do in a business', () => {
  it('lets the owner and admins manage the team, not masters', () => {
    expect(roleCan('OWNER', 'manageTeam')).toBe(true);
    expect(roleCan('ADMIN', 'manageTeam')).toBe(true);
    expect(roleCan('MASTER', 'manageTeam')).toBe(false);
  });

  it("shows everyone's bookings to the owner and admins, a master only their own", () => {
    expect(roleCan('OWNER', 'seeAllBookings')).toBe(true);
    expect(roleCan('ADMIN', 'seeAllBookings')).toBe(true);
    expect(roleCan('MASTER', 'seeAllBookings')).toBe(false);
  });

  it('lets the owner and admins change the business settings, not masters', () => {
    expect(roleCan('OWNER', 'manageSettings')).toBe(true);
    expect(roleCan('ADMIN', 'manageSettings')).toBe(true);
    expect(roleCan('MASTER', 'manageSettings')).toBe(false);
  });

  it('lets only the owner manage the billing', () => {
    expect(roleCan('OWNER', 'manageBilling')).toBe(true);
    expect(roleCan('ADMIN', 'manageBilling')).toBe(false);
    expect(roleCan('MASTER', 'manageBilling')).toBe(false);
  });

  // Invite, change the role of, remove.
  it('lets the owner manage admins and masters, and admins only masters', () => {
    expect(roleManages('OWNER', 'ADMIN')).toBe(true);
    expect(roleManages('OWNER', 'MASTER')).toBe(true);
    expect(roleManages('ADMIN', 'MASTER')).toBe(true);
    expect(roleManages('ADMIN', 'ADMIN')).toBe(false);
    expect(roleManages('MASTER', 'MASTER')).toBe(false);
  });

  // Ownership is handed over (both sides in one transaction), never edited like a role.
  it('lets nobody manage the owner', () => {
    expect(roleManages('OWNER', 'OWNER')).toBe(false);
    expect(roleManages('ADMIN', 'OWNER')).toBe(false);
  });
});
