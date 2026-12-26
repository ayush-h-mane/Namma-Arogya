/**
 * Namma Arogya — Declarative 10-Role RBAC Policy Matrix & Enforcement Engine.
 *
 * Enforces least-privilege separation across all 10 isolated portals with zero cross-contour leaks.
 */

export type RbacRole =
  | "patient"
  | "doctor"
  | "owner"
  | "nurse"
  | "pharmacist"
  | "receptionist"
  | "lab_technician"
  | "manager"
  | "platform_admin"
  | "insurer";

export type RbacPermission =
  | "patient:own_records:read"
  | "patient:own_profile:write"
  | "patient:appointments:book"
  | "patient:insurance:apply"
  | "clinical:longitudinal:read"
  | "clinical:encounter:write"
  | "clinical:prescription:finalize"
  | "clinical:insurance_clearance:issue"
  | "clinical:admission:manage"
  | "facility:staff:onboard"
  | "facility:billing:analytics"
  | "nursing:tasks:complete"
  | "nursing:vitals:append"
  | "nursing:handovers:manage"
  | "pharmacy:rx:verify_dispense"
  | "pharmacy:inventory:manage"
  | "pharmacy:bills:issue"
  | "reception:queue:checkin"
  | "reception:bills:issue"
  | "lab:orders:process"
  | "lab:reports:upload"
  | "manager:shifts:manage"
  | "manager:beds:manage"
  | "manager:payroll_expenses:manage"
  | "insurance:plans:publish"
  | "insurance:underwriting:decide"
  | "platform:entities:verify"
  | "platform:siem:manage"
  | "platform:rbac:read";

export const RBAC_POLICY_MATRIX: Readonly<Record<RbacRole, readonly RbacPermission[]>> = {
  patient: [
    "patient:own_records:read",
    "patient:own_profile:write",
    "patient:appointments:book",
    "patient:insurance:apply",
  ],
  doctor: [
    "clinical:longitudinal:read",
    "clinical:encounter:write",
    "clinical:prescription:finalize",
    "clinical:insurance_clearance:issue",
    "clinical:admission:manage",
  ],
  owner: [
    "facility:staff:onboard",
    "facility:billing:analytics",
  ],
  nurse: [
    "nursing:tasks:complete",
    "nursing:vitals:append",
    "nursing:handovers:manage",
  ],
  pharmacist: [
    "pharmacy:rx:verify_dispense",
    "pharmacy:inventory:manage",
    "pharmacy:bills:issue",
  ],
  receptionist: [
    "reception:queue:checkin",
    "reception:bills:issue",
  ],
  lab_technician: [
    "lab:orders:process",
    "lab:reports:upload",
  ],
  manager: [
    "manager:shifts:manage",
    "manager:beds:manage",
    "manager:payroll_expenses:manage",
  ],
  insurer: [
    "insurance:plans:publish",
    "insurance:underwriting:decide",
  ],
  platform_admin: [
    "platform:entities:verify",
    "platform:siem:manage",
    "platform:rbac:read",
  ],
};

export class RbacAuthorizationError extends Error {
  readonly statusCode = 403;
  readonly code = "RBAC_PERMISSION_DENIED";
  readonly title = "RBAC permission denied";

  constructor(
    readonly role: RbacRole,
    readonly permission: RbacPermission,
    message?: string,
  ) {
    super(message ?? `Role '${role}' is not granted permission '${permission}'.`);
    this.name = "RbacAuthorizationError";
  }
}

export function hasRbacPermission(role: RbacRole, permission: RbacPermission): boolean {
  const grants = RBAC_POLICY_MATRIX[role];
  return Array.isArray(grants) && grants.includes(permission);
}

export function assertRbacPermission(role: RbacRole, permission: RbacPermission): void {
  if (!hasRbacPermission(role, permission)) {
    throw new RbacAuthorizationError(role, permission);
  }
}

export interface RbacRolePolicySummary {
  readonly role: RbacRole;
  readonly permissions: readonly RbacPermission[];
  readonly zero_phi_boundary: boolean;
}

const ZERO_PHI_ROLES = new Set<RbacRole>(["owner", "manager", "platform_admin"]);

export function getRbacPolicyMatrixSummary(): {
  roles: RbacRolePolicySummary[];
  total_permissions: number;
} {
  const roles = (Object.keys(RBAC_POLICY_MATRIX) as RbacRole[]).map((role) => ({
    role,
    permissions: [...RBAC_POLICY_MATRIX[role]],
    zero_phi_boundary: ZERO_PHI_ROLES.has(role),
  }));
  const distinct = new Set<RbacPermission>();
  for (const r of roles) {
    for (const p of r.permissions) distinct.add(p);
  }
  return {
    roles,
    total_permissions: distinct.size,
  };
}
