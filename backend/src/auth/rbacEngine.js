/**
 * Hierarchical Multi-Tenant Role-Based Access Control (RBAC) Engine
 * Evaluates tenant-scoped permissions across the standard role hierarchy:
 * OWNER (Rank 4) -> ADMIN (Rank 3) -> MEMBER (Rank 2) -> GUEST (Rank 1).
 * Supports permission inheritance, custom role overrides, and Express authorization middleware.
 */

export const SAAS_ROLES = {
  OWNER: 'OWNER',
  ADMIN: 'ADMIN',
  MEMBER: 'MEMBER',
  GUEST: 'GUEST'
};

export const ROLE_HIERARCHY_RANK = {
  GUEST: 1,
  MEMBER: 2,
  ADMIN: 3,
  OWNER: 4
};

// Base permissions granted to each role tier
export const BASE_PERMISSIONS = {
  GUEST: [
    'workspace:read',
    'reports:view',
    'comments:create',
    'dashboards:view'
  ],
  MEMBER: [
    'workspace:write',
    'projects:create',
    'projects:update',
    'projects:delete',
    'exports:run',
    'data:query'
  ],
  ADMIN: [
    'members:invite',
    'members:remove',
    'integrations:manage',
    'api_keys:create',
    'api_keys:revoke',
    'audit_logs:view',
    'roles:assign'
  ],
  OWNER: [
    'billing:manage',
    'billing:invoices',
    'tenant:update_settings',
    'tenant:transfer_ownership',
    'tenant:delete',
    'sso:configure'
  ]
};

export class HierarchicalRbacEngine {
  constructor(options = {}) {
    this.roleHierarchy = options.roleHierarchy || ROLE_HIERARCHY_RANK;
    this.customPermissionsMap = options.customPermissions || {};
  }

  /**
   * Computes the complete effective set of permissions for a role including hierarchy inheritance
   * @param {string} role - 'OWNER' | 'ADMIN' | 'MEMBER' | 'GUEST'
   * @returns {Set<string>} Inherited permissions set
   */
  getEffectivePermissions(role) {
    const targetRank = this.roleHierarchy[role] || 0;
    const effective = new Set();

    // Collect all permissions for roles at or below targetRank
    for (const [r, rank] of Object.entries(this.roleHierarchy)) {
      if (rank <= targetRank && BASE_PERMISSIONS[r]) {
        BASE_PERMISSIONS[r].forEach(p => effective.add(p));
      }
    }

    // Apply custom overrides if defined
    if (this.customPermissionsMap[role]) {
      this.customPermissionsMap[role].forEach(p => effective.add(p));
    }

    return effective;
  }

  /**
   * Evaluates if a user role has a specific permission
   * @param {string} role - User role
   * @param {string} permission - 'billing:manage' or wildcard 'workspace:*'
   * @returns {boolean}
   */
  hasPermission(role, permission) {
    if (!role) return false;
    const permissions = this.getEffectivePermissions(role);

    if (permissions.has(permission)) return true;

    // Check wildcard match (e.g. 'workspace:*')
    const [resource] = permission.split(':');
    if (permissions.has(`${resource}:*`) || permissions.has('*')) {
      return true;
    }

    return false;
  }

  /**
   * Evaluates user access within a specific tenant context
   * @param {Object} user - { id, tenantMemberships: [{ tenantId, role }] }
   * @param {string} targetTenantId - Organization/Workspace identifier
   * @param {string} requiredPermission - Required permission string
   * @returns {Object} Evaluation decision and context
   */
  evaluateTenantAccess(user, targetTenantId, requiredPermission) {
    if (!user) {
      return {
        granted: false,
        reason: 'UNAUTHENTICATED',
        message: 'Authentication required'
      };
    }

    const memberships = user.tenantMemberships || [];
    const tenantMembership = memberships.find(m => m.tenantId === targetTenantId);

    if (!tenantMembership) {
      return {
        granted: false,
        reason: 'TENANT_ISOLATION_BREACH',
        message: `User ${user.id} has no membership or access rights in tenant "${targetTenantId}"`
      };
    }

    const userRole = tenantMembership.role;
    const allowed = this.hasPermission(userRole, requiredPermission);

    return {
      granted: allowed,
      userId: user.id,
      tenantId: targetTenantId,
      userRole,
      roleRank: this.roleHierarchy[userRole] || 0,
      requiredPermission,
      reason: allowed ? 'AUTHORIZED' : 'INSUFFICIENT_PRIVILEGES',
      message: allowed 
        ? `Permission "${requiredPermission}" granted for role ${userRole}`
        : `Role ${userRole} lacks permission "${requiredPermission}"`
    };
  }

  /**
   * Express middleware factory for enforcing tenant-scoped RBAC permissions
   * @param {string} requiredPermission - e.g. 'billing:manage'
   */
  requirePermissionMiddleware(requiredPermission) {
    return (req, res, next) => {
      const user = req.user;
      const tenantId = req.headers['x-tenant-id'] || req.params.tenantId || req.query.tenantId;

      if (!tenantId) {
        return res.status(400).json({ error: 'Missing x-tenant-id header or param' });
      }

      const decision = this.evaluateTenantAccess(user, tenantId, requiredPermission);

      if (!decision.granted) {
        return res.status(403).json({
          error: 'Forbidden',
          reason: decision.reason,
          message: decision.message
        });
      }

      req.tenantContext = {
        tenantId,
        role: decision.userRole,
        rank: decision.roleRank
      };

      next();
    };
  }
}

export const defaultEngine = new HierarchicalRbacEngine();
export const hasPermission = (role, permission) => defaultEngine.hasPermission(role, permission);
export const evaluateTenantAccess = (user, tenantId, permission) => defaultEngine.evaluateTenantAccess(user, tenantId, permission);
export const requirePermissionMiddleware = (permission) => defaultEngine.requirePermissionMiddleware(permission);

export default HierarchicalRbacEngine;
