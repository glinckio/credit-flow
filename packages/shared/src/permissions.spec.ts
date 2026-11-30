import { describe, expect, it } from 'vitest';
import { ROLES, Role } from './enums.js';
import {
  Permission,
  ROLE_PERMISSIONS,
  canReceiveDecideGrant,
  effectivePermissions,
  hasPermission,
} from './permissions.js';

const ALL = Object.values(Permission);

/** Expected matrix from the approved plan (section 5). ✔ = granted. */
const EXPECTED: Record<Permission, Record<Role, boolean>> = {
  'user.manage': { ADMIN: true, ANALYST: false, OPERATOR: false },
  'audit.read': { ADMIN: true, ANALYST: false, OPERATOR: false },
  'dashboard.read': { ADMIN: true, ANALYST: true, OPERATOR: true },
  'customer.read': { ADMIN: true, ANALYST: true, OPERATOR: true },
  'customer.write': { ADMIN: true, ANALYST: false, OPERATOR: true },
  'application.read': { ADMIN: true, ANALYST: true, OPERATOR: true },
  'application.write': { ADMIN: true, ANALYST: false, OPERATOR: true },
  'application.cancel': { ADMIN: true, ANALYST: false, OPERATOR: true },
  'application.review': { ADMIN: false, ANALYST: true, OPERATOR: false },
  'application.assign': { ADMIN: true, ANALYST: false, OPERATOR: false },
  'application.reopen': { ADMIN: true, ANALYST: false, OPERATOR: false },
  'application.decide': { ADMIN: false, ANALYST: true, OPERATOR: false },
  'document.read': { ADMIN: true, ANALYST: true, OPERATOR: true },
  'document.upload': { ADMIN: true, ANALYST: false, OPERATOR: true },
  'document.validate': { ADMIN: false, ANALYST: true, OPERATOR: false },
  'ai_analysis.read': { ADMIN: true, ANALYST: true, OPERATOR: false },
  'ai_analysis.request': { ADMIN: false, ANALYST: true, OPERATOR: false },
  'ai_analysis.metrics': { ADMIN: true, ANALYST: false, OPERATOR: false },
  'agent_ops.read': { ADMIN: true, ANALYST: false, OPERATOR: false },
  'agent_ops.request': { ADMIN: true, ANALYST: false, OPERATOR: false },
  'agent_ops.review': { ADMIN: true, ANALYST: false, OPERATOR: false },
  'agent_ops.authorize_implementation': { ADMIN: true, ANALYST: false, OPERATOR: false },
  'agent_ops.execute_implementation': { ADMIN: true, ANALYST: false, OPERATOR: false },
};

describe('permission matrix', () => {
  it.each(ROLES.flatMap((role) => ALL.map((permission) => [role, permission] as const)))(
    '%s → %s matches the approved plan (without canDecide grant)',
    (role, permission) => {
      expect(hasPermission({ role, canDecide: false }, permission)).toBe(
        EXPECTED[permission][role],
      );
    },
  );

  it('never lists APPLICATION_DECIDE in the static role table', () => {
    for (const role of ROLES) {
      expect(ROLE_PERMISSIONS[role]).not.toContain(Permission.APPLICATION_DECIDE);
    }
  });

  it('grants decide to an operator only with the explicit canDecide grant', () => {
    expect(
      hasPermission({ role: Role.OPERATOR, canDecide: true }, Permission.APPLICATION_DECIDE),
    ).toBe(true);
    expect(
      hasPermission({ role: Role.OPERATOR, canDecide: false }, Permission.APPLICATION_DECIDE),
    ).toBe(false);
  });

  it('lets an operator read AI analyses only with the decide grant, never request them', () => {
    const granted = { role: Role.OPERATOR, canDecide: true };
    expect(hasPermission(granted, Permission.AI_ANALYSIS_READ)).toBe(true);
    expect(hasPermission(granted, Permission.AI_ANALYSIS_REQUEST)).toBe(false);
    expect(
      hasPermission({ role: Role.OPERATOR, canDecide: false }, Permission.AI_ANALYSIS_READ),
    ).toBe(false);
  });

  it('shows the aggregated AI metrics to admins only', () => {
    expect(
      hasPermission({ role: Role.ADMIN, canDecide: false }, Permission.AI_ANALYSIS_METRICS),
    ).toBe(true);
    for (const user of [
      { role: Role.ANALYST, canDecide: false },
      { role: Role.OPERATOR, canDecide: true },
    ])
      expect(hasPermission(user, Permission.AI_ANALYSIS_METRICS)).toBe(false);
  });

  it('ignores canDecide for admins (segregation of duties)', () => {
    expect(
      hasPermission({ role: Role.ADMIN, canDecide: true }, Permission.APPLICATION_DECIDE),
    ).toBe(false);
    expect(canReceiveDecideGrant(Role.ADMIN)).toBe(false);
    expect(canReceiveDecideGrant(Role.ANALYST)).toBe(false);
    expect(canReceiveDecideGrant(Role.OPERATOR)).toBe(true);
  });

  it('returns no duplicates', () => {
    for (const role of ROLES) {
      const perms = effectivePermissions({ role, canDecide: true });
      expect(new Set(perms).size).toBe(perms.length);
    }
  });
});
