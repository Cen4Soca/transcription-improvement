import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { listUsersHandler, createUserHandler, updateUserHandler } from './admin-users.js';


vi.mock('../utils/auth-middleware.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/auth-middleware.js')>();
  const { forbiddenError } = await import('../utils/error-handler.js');
  return {
    ...actual,
    // Handler unit tests isolate handler logic from identity resolution by
    // reproducing claim-based extraction (sub -> userId). The real extractUser's
    // canonical-userId resolution is covered in auth-middleware.test.ts.
    extractUser: vi.fn(async (event: any) => {
      const claims = event.requestContext.authorizer.jwt.claims;
      const sub = (claims['sub'] as string) ?? '';
      if (!sub) {
        throw forbiddenError('Authentication information is invalid.', 'Missing sub claim in JWT');
      }
      const role = (claims['custom:role'] as string) || 'REVIEWER';
      return {
        userId: sub,
        email: (claims['email'] as string) ?? '',
        displayName: (claims['custom:displayName'] as string) ?? '',
        role,
      };
    }),
  };
});

vi.mock('../repositories/user-repository.js', () => ({
  getAllUsers: vi.fn(),
  getUserById: vi.fn(),
  getUserByEmail: vi.fn(),
  createUser: vi.fn(),
  updateUser: vi.fn(),
}));

vi.mock('../services/cognito-service.js', () => ({
  createCognitoUser: vi.fn(),
  disableCognitoUser: vi.fn(),
  enableCognitoUser: vi.fn(),
  globalSignOutCognitoUser: vi.fn(),
  updateCognitoUserRole: vi.fn(),
}));

vi.mock('uuid', () => ({
  v4: () => 'generated-uuid-001',
}));

vi.mock('../services/audit-service.js', () => ({
  recordAuditLog: vi.fn(),
}));

vi.mock('../services/user-service.js', () => ({
  updateUserProfile: vi.fn(),
}));

import {
  getAllUsers,
  getUserById,
  getUserByEmail,
  createUser,
  updateUser,
} from '../repositories/user-repository.js';
import { updateUserProfile } from '../services/user-service.js';
import { recordAuditLog } from '../services/audit-service.js';
import {
  createCognitoUser,
  disableCognitoUser,
  enableCognitoUser,
  globalSignOutCognitoUser,
  updateCognitoUserRole,
} from '../services/cognito-service.js';

const mockedGetAllUsers = vi.mocked(getAllUsers);
const mockedGetUserById = vi.mocked(getUserById);
const mockedGetUserByEmail = vi.mocked(getUserByEmail);
const mockedCreateUser = vi.mocked(createUser);
const mockedUpdateUser = vi.mocked(updateUser);
const mockedCreateCognitoUser = vi.mocked(createCognitoUser);
const mockedDisableCognitoUser = vi.mocked(disableCognitoUser);
const mockedEnableCognitoUser = vi.mocked(enableCognitoUser);
const mockedGlobalSignOutCognitoUser = vi.mocked(globalSignOutCognitoUser);
const mockedUpdateCognitoUserRole = vi.mocked(updateCognitoUserRole);
const mockedUpdateUserProfile = vi.mocked(updateUserProfile);
const mockedRecordAuditLog = vi.mocked(recordAuditLog);

function createEvent(
  overrides: Partial<{
    userId: string;
    email: string;
    role: string;
    displayName: string;
    method: string;
    path: string;
    pathParameters: Record<string, string>;
    body: string | undefined;
  }> = {}
): APIGatewayProxyEventV2WithJWTAuthorizer {
  const {
    userId = 'admin-001',
    email = 'admin@example.com',
    role = 'ADMIN',
    displayName = 'Admin User',
    method = 'GET',
    path = '/admin/users',
    pathParameters,
    body,
  } = overrides;

  return {
    version: '2.0',
    routeKey: `${method} ${path}`,
    rawPath: path,
    rawQueryString: '',
    headers: { 'content-type': 'application/json' },
    queryStringParameters: undefined,
    pathParameters,
    body,
    requestContext: {
      accountId: '123456789012',
      apiId: 'api-id',
      authorizer: {
        jwt: {
          claims: {
            sub: userId,
            email,
            'custom:role': role,
            'custom:displayName': displayName,
          },
          scopes: [],
        },
      },
      domainName: 'api.example.com',
      domainPrefix: 'api',
      http: {
        method,
        path,
        protocol: 'HTTP/1.1',
        sourceIp: '127.0.0.1',
        userAgent: 'test',
      },
      requestId: 'req-id',
      routeKey: `${method} ${path}`,
      stage: '$default',
      time: '01/Jan/2024:00:00:00 +0000',
      timeEpoch: 1704067200000,
    },
    isBase64Encoded: false,
  } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;
}

const sampleUsers = [
  {
    userId: 'user-001',
    email: 'reviewer@example.com',
    displayName: 'Reviewer One',
    role: 'REVIEWER' as const,
    isActive: true,
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
  },
  {
    userId: 'user-002',
    email: 'leader@example.com',
    displayName: 'Team Leader',
    role: 'TEAM_LEADER' as const,
    isActive: true,
    createdAt: '2024-01-02T00:00:00.000Z',
    updatedAt: '2024-01-02T00:00:00.000Z',
  },
];

describe('GET /admin/users - listUsersHandler', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns all users for ADMIN', async () => {
    mockedGetAllUsers.mockResolvedValue(sampleUsers);

    const event = createEvent();
    const result = await listUsersHandler(event);

    expect(result.statusCode).toBe(200);
    const body = JSON.parse(result.body as string);
    expect(body.data).toHaveLength(2);
    expect(body.data[0].email).toBe('reviewer@example.com');
  });

  it('returns 403 for non-ADMIN user', async () => {
    const event = createEvent({ role: 'REVIEWER' });
    const result = await listUsersHandler(event);

    expect(result.statusCode).toBe(403);
    const body = JSON.parse(result.body as string);
    expect(body.error.code).toBe('FORBIDDEN');
    expect(body.error.message).toContain('do not have permission');
  });

  it('returns 403 for TEAM_LEADER', async () => {
    const event = createEvent({ role: 'TEAM_LEADER' });
    const result = await listUsersHandler(event);

    expect(result.statusCode).toBe(403);
    const body = JSON.parse(result.body as string);
    expect(body.error.code).toBe('FORBIDDEN');
  });

  it('returns empty array when no users exist', async () => {
    mockedGetAllUsers.mockResolvedValue([]);

    const event = createEvent();
    const result = await listUsersHandler(event);

    expect(result.statusCode).toBe(200);
    const body = JSON.parse(result.body as string);
    expect(body.data).toEqual([]);
  });
});

describe('POST /admin/users - createUserHandler', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('creates a new user with REVIEWER role', async () => {
    mockedGetUserByEmail.mockResolvedValue(null);
    mockedCreateCognitoUser.mockResolvedValue(undefined);
    mockedCreateUser.mockResolvedValue({
      userId: 'generated-uuid-001',
      email: 'new@example.com',
      displayName: 'New User',
      role: 'REVIEWER',
      isActive: true,
      createdAt: '2024-01-10T00:00:00.000Z',
      updatedAt: '2024-01-10T00:00:00.000Z',
    });

    const event = createEvent({
      method: 'POST',
      body: JSON.stringify({
        email: 'new@example.com',
        displayName: 'New User',
        role: 'REVIEWER',
      }),
    });
    const result = await createUserHandler(event);

    expect(result.statusCode).toBe(201);
    const body = JSON.parse(result.body as string);
    expect(body.data.email).toBe('new@example.com');
    expect(body.data.role).toBe('REVIEWER');
    expect(body.data.isActive).toBe(true);
    expect(mockedCreateCognitoUser).toHaveBeenCalledWith({
      email: 'new@example.com',
      displayName: 'New User',
      role: 'REVIEWER',
    });
  });

  it('creates a user with TEAM_LEADER role', async () => {
    mockedGetUserByEmail.mockResolvedValue(null);
    mockedCreateCognitoUser.mockResolvedValue(undefined);
    mockedCreateUser.mockResolvedValue({
      userId: 'generated-uuid-001',
      email: 'leader@example.com',
      displayName: 'Leader',
      role: 'TEAM_LEADER',
      isActive: true,
      createdAt: '2024-01-10T00:00:00.000Z',
      updatedAt: '2024-01-10T00:00:00.000Z',
    });

    const event = createEvent({
      method: 'POST',
      body: JSON.stringify({
        email: 'leader@example.com',
        displayName: 'Leader',
        role: 'TEAM_LEADER',
      }),
    });
    const result = await createUserHandler(event);

    expect(result.statusCode).toBe(201);
    const body = JSON.parse(result.body as string);
    expect(body.data.role).toBe('TEAM_LEADER');
  });

  it('creates a user with ADMIN role', async () => {
    mockedGetUserByEmail.mockResolvedValue(null);
    mockedCreateCognitoUser.mockResolvedValue(undefined);
    mockedCreateUser.mockResolvedValue({
      userId: 'generated-uuid-001',
      email: 'admin2@example.com',
      displayName: 'Admin Two',
      role: 'ADMIN',
      isActive: true,
      createdAt: '2024-01-10T00:00:00.000Z',
      updatedAt: '2024-01-10T00:00:00.000Z',
    });

    const event = createEvent({
      method: 'POST',
      body: JSON.stringify({
        email: 'admin2@example.com',
        displayName: 'Admin Two',
        role: 'ADMIN',
      }),
    });
    const result = await createUserHandler(event);

    expect(result.statusCode).toBe(201);
    const body = JSON.parse(result.body as string);
    expect(body.data.role).toBe('ADMIN');
  });

  it('returns 403 for non-ADMIN user', async () => {
    const event = createEvent({
      role: 'REVIEWER',
      method: 'POST',
      body: JSON.stringify({
        email: 'new@example.com',
        displayName: 'New User',
        role: 'REVIEWER',
      }),
    });
    const result = await createUserHandler(event);

    expect(result.statusCode).toBe(403);
  });

  it('returns 400 when email is missing', async () => {
    const event = createEvent({
      method: 'POST',
      body: JSON.stringify({
        displayName: 'New User',
        role: 'REVIEWER',
      }),
    });
    const result = await createUserHandler(event);

    expect(result.statusCode).toBe(400);
    const body = JSON.parse(result.body as string);
    expect(body.error.message).toContain('Email is required');
  });

  it('returns 400 when displayName is missing', async () => {
    const event = createEvent({
      method: 'POST',
      body: JSON.stringify({
        email: 'new@example.com',
        role: 'REVIEWER',
      }),
    });
    const result = await createUserHandler(event);

    expect(result.statusCode).toBe(400);
    const body = JSON.parse(result.body as string);
    expect(body.error.message).toContain('Display name is required');
  });

  it('returns 400 when role is invalid', async () => {
    const event = createEvent({
      method: 'POST',
      body: JSON.stringify({
        email: 'new@example.com',
        displayName: 'New User',
        role: 'INVALID_ROLE',
      }),
    });
    const result = await createUserHandler(event);

    expect(result.statusCode).toBe(400);
    const body = JSON.parse(result.body as string);
    expect(body.error.message).toContain('Role must be one of REVIEWER, TEAM_LEADER, or ADMIN');
  });

  it('returns 400 when email already exists', async () => {
    mockedGetUserByEmail.mockResolvedValue(sampleUsers[0]);

    const event = createEvent({
      method: 'POST',
      body: JSON.stringify({
        email: 'reviewer@example.com',
        displayName: 'Duplicate',
        role: 'REVIEWER',
      }),
    });
    const result = await createUserHandler(event);

    expect(result.statusCode).toBe(400);
    const body = JSON.parse(result.body as string);
    expect(body.error.message).toContain('already registered');
  });

  it('returns 400 when body is invalid JSON', async () => {
    const event = createEvent({
      method: 'POST',
      body: 'not-json',
    });
    const result = await createUserHandler(event);

    expect(result.statusCode).toBe(400);
    const body = JSON.parse(result.body as string);
    expect(body.error.message).toContain('not valid JSON');
  });

  it('returns 500 when Cognito user creation fails', async () => {
    mockedGetUserByEmail.mockResolvedValue(null);
    mockedCreateCognitoUser.mockRejectedValue(new Error('Cognito error'));

    const event = createEvent({
      method: 'POST',
      body: JSON.stringify({
        email: 'new@example.com',
        displayName: 'New User',
        role: 'REVIEWER',
      }),
    });
    const result = await createUserHandler(event);

    expect(result.statusCode).toBe(500);
    const body = JSON.parse(result.body as string);
    expect(body.error.message).toContain('Failed to register the user in Cognito');
  });

  it('returns 500 when DynamoDB user creation fails', async () => {
    mockedGetUserByEmail.mockResolvedValue(null);
    mockedCreateCognitoUser.mockResolvedValue(undefined);
    mockedCreateUser.mockRejectedValue(new Error('DynamoDB error'));

    const event = createEvent({
      method: 'POST',
      body: JSON.stringify({
        email: 'new@example.com',
        displayName: 'New User',
        role: 'REVIEWER',
      }),
    });
    const result = await createUserHandler(event);

    expect(result.statusCode).toBe(500);
    const body = JSON.parse(result.body as string);
    expect(body.error.message).toContain('Failed to register the user');
  });
});

describe('PATCH /admin/users/{userId} - updateUserHandler', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('updates user role', async () => {
    mockedGetUserById.mockResolvedValue(sampleUsers[0]);
    mockedUpdateCognitoUserRole.mockResolvedValue(undefined);
    mockedGlobalSignOutCognitoUser.mockResolvedValue(undefined);
    mockedUpdateUser.mockResolvedValue({
      ...sampleUsers[0],
      role: 'TEAM_LEADER',
      updatedAt: '2024-01-15T00:00:00.000Z',
    });

    const event = createEvent({
      method: 'PATCH',
      path: '/admin/users/user-001',
      pathParameters: { userId: 'user-001' },
      body: JSON.stringify({ role: 'TEAM_LEADER' }),
    });
    const result = await updateUserHandler(event);

    expect(result.statusCode).toBe(200);
    const body = JSON.parse(result.body as string);
    expect(body.data.role).toBe('TEAM_LEADER');
    // Verify role change goes through AdminUpdateUserAttributes
    expect(mockedUpdateCognitoUserRole).toHaveBeenCalledWith('reviewer@example.com', 'TEAM_LEADER');
    expect(mockedDisableCognitoUser).not.toHaveBeenCalled();
    // A real role change now forces a single global sign-out so the new role
    // takes effect immediately (role-change session invalidation).
    expect(mockedGlobalSignOutCognitoUser).toHaveBeenCalledTimes(1);
    expect(mockedGlobalSignOutCognitoUser).toHaveBeenCalledWith('reviewer@example.com');
  });

  it('disables user and invalidates sessions', async () => {
    mockedGetUserById.mockResolvedValue(sampleUsers[0]);
    mockedGlobalSignOutCognitoUser.mockResolvedValue(undefined);
    mockedDisableCognitoUser.mockResolvedValue(undefined);
    mockedUpdateUser.mockResolvedValue({
      ...sampleUsers[0],
      isActive: false,
      updatedAt: '2024-01-15T00:00:00.000Z',
    });

    const event = createEvent({
      method: 'PATCH',
      path: '/admin/users/user-001',
      pathParameters: { userId: 'user-001' },
      body: JSON.stringify({ isActive: false }),
    });
    const result = await updateUserHandler(event);

    expect(result.statusCode).toBe(200);
    const body = JSON.parse(result.body as string);
    expect(body.data.isActive).toBe(false);
    // Verify Cognito operations were called in correct order
    expect(mockedGlobalSignOutCognitoUser).toHaveBeenCalledWith('reviewer@example.com');
    expect(mockedDisableCognitoUser).toHaveBeenCalledWith('reviewer@example.com');
  });

  it('updates both role and isActive simultaneously', async () => {
    mockedGetUserById.mockResolvedValue(sampleUsers[0]);
    mockedUpdateCognitoUserRole.mockResolvedValue(undefined);
    mockedGlobalSignOutCognitoUser.mockResolvedValue(undefined);
    mockedDisableCognitoUser.mockResolvedValue(undefined);
    mockedUpdateUser.mockResolvedValue({
      ...sampleUsers[0],
      role: 'ADMIN',
      isActive: false,
      updatedAt: '2024-01-15T00:00:00.000Z',
    });

    const event = createEvent({
      method: 'PATCH',
      path: '/admin/users/user-001',
      pathParameters: { userId: 'user-001' },
      body: JSON.stringify({ role: 'ADMIN', isActive: false }),
    });
    const result = await updateUserHandler(event);

    expect(result.statusCode).toBe(200);
    const body = JSON.parse(result.body as string);
    expect(body.data.role).toBe('ADMIN');
    expect(body.data.isActive).toBe(false);
    expect(mockedGlobalSignOutCognitoUser).toHaveBeenCalled();
    expect(mockedDisableCognitoUser).toHaveBeenCalled();
    expect(mockedUpdateCognitoUserRole).toHaveBeenCalledWith('reviewer@example.com', 'ADMIN');
  });

  it('returns 403 for non-ADMIN user', async () => {
    const event = createEvent({
      role: 'REVIEWER',
      method: 'PATCH',
      path: '/admin/users/user-001',
      pathParameters: { userId: 'user-001' },
      body: JSON.stringify({ role: 'TEAM_LEADER' }),
    });
    const result = await updateUserHandler(event);

    expect(result.statusCode).toBe(403);
  });

  it('returns 400 when userId is missing from path', async () => {
    const event = createEvent({
      method: 'PATCH',
      path: '/admin/users/',
      pathParameters: undefined,
      body: JSON.stringify({ role: 'TEAM_LEADER' }),
    });
    const result = await updateUserHandler(event);

    expect(result.statusCode).toBe(400);
    const body = JSON.parse(result.body as string);
    expect(body.error.message).toContain('User ID is required');
  });

  it('returns 400 when role is invalid', async () => {
    const event = createEvent({
      method: 'PATCH',
      path: '/admin/users/user-001',
      pathParameters: { userId: 'user-001' },
      body: JSON.stringify({ role: 'SUPER_ADMIN' }),
    });
    const result = await updateUserHandler(event);

    expect(result.statusCode).toBe(400);
    const body = JSON.parse(result.body as string);
    expect(body.error.message).toContain('Role must be one of REVIEWER, TEAM_LEADER, or ADMIN');
  });

  it('returns 400 when isActive is not boolean', async () => {
    const event = createEvent({
      method: 'PATCH',
      path: '/admin/users/user-001',
      pathParameters: { userId: 'user-001' },
      body: JSON.stringify({ isActive: 'false' }),
    });
    const result = await updateUserHandler(event);

    expect(result.statusCode).toBe(400);
    const body = JSON.parse(result.body as string);
    expect(body.error.message).toContain('isActive must be a boolean');
  });

  it('returns 400 when no update fields are provided', async () => {
    const event = createEvent({
      method: 'PATCH',
      path: '/admin/users/user-001',
      pathParameters: { userId: 'user-001' },
      body: JSON.stringify({}),
    });
    const result = await updateUserHandler(event);

    expect(result.statusCode).toBe(400);
    const body = JSON.parse(result.body as string);
    expect(body.error.message).toContain('at least one field to update');
  });

  it('returns 404 when user does not exist', async () => {
    mockedGetUserById.mockResolvedValue(null);

    const event = createEvent({
      method: 'PATCH',
      path: '/admin/users/nonexistent',
      pathParameters: { userId: 'nonexistent' },
      body: JSON.stringify({ role: 'TEAM_LEADER' }),
    });
    const result = await updateUserHandler(event);

    expect(result.statusCode).toBe(404);
    const body = JSON.parse(result.body as string);
    expect(body.error.message).toContain('User not found');
  });

  it('returns 500 when Cognito disable fails', async () => {
    mockedGetUserById.mockResolvedValue(sampleUsers[0]);
    mockedGlobalSignOutCognitoUser.mockRejectedValue(new Error('Cognito timeout'));

    const event = createEvent({
      method: 'PATCH',
      path: '/admin/users/user-001',
      pathParameters: { userId: 'user-001' },
      body: JSON.stringify({ isActive: false }),
    });
    const result = await updateUserHandler(event);

    expect(result.statusCode).toBe(500);
    const body = JSON.parse(result.body as string);
    expect(body.error.message).toContain('Failed to deactivate the user');
  });

  it('returns 500 when DynamoDB update fails', async () => {
    mockedGetUserById.mockResolvedValue(sampleUsers[0]);
    // A role change now signs out first; let it resolve so the flow reaches
    // the DynamoDB persist step that this test exercises.
    mockedUpdateCognitoUserRole.mockResolvedValue(undefined);
    mockedGlobalSignOutCognitoUser.mockResolvedValue(undefined);
    mockedUpdateUser.mockRejectedValue(new Error('DynamoDB error'));

    const event = createEvent({
      method: 'PATCH',
      path: '/admin/users/user-001',
      pathParameters: { userId: 'user-001' },
      body: JSON.stringify({ role: 'TEAM_LEADER' }),
    });
    const result = await updateUserHandler(event);

    expect(result.statusCode).toBe(500);
    const body = JSON.parse(result.body as string);
    expect(body.error.message).toContain('Failed to update the user information');
  });

  it('returns 500 when Cognito role update fails', async () => {
    mockedGetUserById.mockResolvedValue(sampleUsers[0]);
    mockedUpdateCognitoUserRole.mockRejectedValue(new Error('Cognito role update error'));

    const event = createEvent({
      method: 'PATCH',
      path: '/admin/users/user-001',
      pathParameters: { userId: 'user-001' },
      body: JSON.stringify({ role: 'ADMIN' }),
    });
    const result = await updateUserHandler(event);

    expect(result.statusCode).toBe(500);
    const body = JSON.parse(result.body as string);
    expect(body.error.message).toContain('Failed to change the role');
  });

  it('does not call updateCognitoUserRole when role is unchanged', async () => {
    mockedGetUserById.mockResolvedValue(sampleUsers[0]); // role is REVIEWER
    mockedUpdateUser.mockResolvedValue({
      ...sampleUsers[0],
      isActive: false,
      updatedAt: '2024-01-15T00:00:00.000Z',
    });
    mockedGlobalSignOutCognitoUser.mockResolvedValue(undefined);
    mockedDisableCognitoUser.mockResolvedValue(undefined);

    const event = createEvent({
      method: 'PATCH',
      path: '/admin/users/user-001',
      pathParameters: { userId: 'user-001' },
      body: JSON.stringify({ role: 'REVIEWER', isActive: false }),
    });
    const result = await updateUserHandler(event);

    expect(result.statusCode).toBe(200);
    // Role is the same, so AdminUpdateUserAttributes should NOT be called
    expect(mockedUpdateCognitoUserRole).not.toHaveBeenCalled();
  });

  it('re-enables a disabled user and calls Cognito enable (no disable/signout)', async () => {
    mockedGetUserById.mockResolvedValue({ ...sampleUsers[0], isActive: false });
    mockedEnableCognitoUser.mockResolvedValue(undefined);
    mockedUpdateUser.mockResolvedValue({
      ...sampleUsers[0],
      isActive: true,
      updatedAt: '2024-01-15T00:00:00.000Z',
    });

    const event = createEvent({
      method: 'PATCH',
      path: '/admin/users/user-001',
      pathParameters: { userId: 'user-001' },
      body: JSON.stringify({ isActive: true }),
    });
    const result = await updateUserHandler(event);

    expect(result.statusCode).toBe(200);
    const body = JSON.parse(result.body as string);
    expect(body.data.isActive).toBe(true);
    // Enables the Cognito account so the user can log in again
    expect(mockedEnableCognitoUser).toHaveBeenCalledWith('reviewer@example.com');
    // Does not run any disable-related Cognito operations
    expect(mockedDisableCognitoUser).not.toHaveBeenCalled();
    expect(mockedGlobalSignOutCognitoUser).not.toHaveBeenCalled();
  });

  it('does not call Cognito enable when user is already active', async () => {
    // sampleUsers[0] is already active
    mockedGetUserById.mockResolvedValue({ ...sampleUsers[0], isActive: true });
    mockedUpdateUser.mockResolvedValue({
      ...sampleUsers[0],
      isActive: true,
      updatedAt: '2024-01-15T00:00:00.000Z',
    });

    const event = createEvent({
      method: 'PATCH',
      path: '/admin/users/user-001',
      pathParameters: { userId: 'user-001' },
      body: JSON.stringify({ isActive: true }),
    });
    const result = await updateUserHandler(event);

    expect(result.statusCode).toBe(200);
    expect(mockedEnableCognitoUser).not.toHaveBeenCalled();
    expect(mockedDisableCognitoUser).not.toHaveBeenCalled();
    expect(mockedGlobalSignOutCognitoUser).not.toHaveBeenCalled();
  });

  it('returns 500 when Cognito enable fails', async () => {
    mockedGetUserById.mockResolvedValue({ ...sampleUsers[0], isActive: false });
    mockedEnableCognitoUser.mockRejectedValue(new Error('Cognito enable failed'));

    const event = createEvent({
      method: 'PATCH',
      path: '/admin/users/user-001',
      pathParameters: { userId: 'user-001' },
      body: JSON.stringify({ isActive: true }),
    });
    const result = await updateUserHandler(event);

    expect(result.statusCode).toBe(500);
    expect(mockedUpdateUser).not.toHaveBeenCalled();
  });

  it('delegates displayName/email updates to updateUserProfile', async () => {
    mockedGetUserById.mockResolvedValue(sampleUsers[0]);
    mockedUpdateUserProfile.mockResolvedValue({
      ...sampleUsers[0],
      displayName: 'Renamed',
      email: 'renamed@example.com',
    });

    const event = createEvent({
      method: 'PATCH',
      path: '/admin/users/user-001',
      pathParameters: { userId: 'user-001' },
      body: JSON.stringify({ displayName: 'Renamed', email: 'renamed@example.com' }),
    });
    const result = await updateUserHandler(event);

    expect(result.statusCode).toBe(200);
    expect(mockedUpdateUserProfile).toHaveBeenCalledWith({
      actor: { userId: 'admin-001', role: 'ADMIN' },
      targetUserId: 'user-001',
      fields: { displayName: 'Renamed', email: 'renamed@example.com' },
    });
    const body = JSON.parse(result.body as string);
    expect(body.data.email).toBe('renamed@example.com');
  });

  it('returns 200 and updates DynamoDB when Cognito tolerates a missing custom:role attribute (shared pool)', async () => {
    mockedGetUserById.mockResolvedValue(sampleUsers[0]);
    // cognito-service swallowed the missing-attribute error and resolved normally.
    mockedUpdateCognitoUserRole.mockResolvedValue(undefined);
    mockedUpdateUser.mockResolvedValue({
      ...sampleUsers[0],
      role: 'TEAM_LEADER',
      updatedAt: '2024-01-15T00:00:00.000Z',
    });

    const event = createEvent({
      method: 'PATCH',
      path: '/admin/users/user-001',
      pathParameters: { userId: 'user-001' },
      body: JSON.stringify({ role: 'TEAM_LEADER' }),
    });
    const result = await updateUserHandler(event);

    expect(result.statusCode).toBe(200);
    const body = JSON.parse(result.body as string);
    expect(body.data.role).toBe('TEAM_LEADER');
    // DynamoDB (source of truth) must be updated with the new role.
    expect(mockedUpdateUser).toHaveBeenCalledWith('user-001', {
      role: 'TEAM_LEADER',
      isActive: undefined,
    });
  });

  it('updates both role and profile fields in a single request', async () => {
    mockedGetUserById.mockResolvedValue(sampleUsers[0]);
    mockedUpdateCognitoUserRole.mockResolvedValue(undefined);
    mockedUpdateUser.mockResolvedValue({ ...sampleUsers[0], role: 'TEAM_LEADER' });
    mockedUpdateUserProfile.mockResolvedValue({
      ...sampleUsers[0],
      role: 'TEAM_LEADER',
      displayName: 'Renamed',
    });

    const event = createEvent({
      method: 'PATCH',
      path: '/admin/users/user-001',
      pathParameters: { userId: 'user-001' },
      body: JSON.stringify({ role: 'TEAM_LEADER', displayName: 'Renamed' }),
    });
    const result = await updateUserHandler(event);

    expect(result.statusCode).toBe(200);
    expect(mockedUpdateCognitoUserRole).toHaveBeenCalled();
    expect(mockedUpdateUserProfile).toHaveBeenCalled();
  });
});

describe('PATCH /admin/users/{userId} - role-change session invalidation matrix', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // Target used for role-change cases. ADMIN so we can exercise demotion
  // (ADMIN -> REVIEWER); REVIEWER cases reuse sampleUsers[0].
  const adminTarget = {
    userId: 'user-003',
    email: 'target@example.com',
    displayName: 'Target Admin',
    role: 'ADMIN' as const,
    isActive: true,
    createdAt: '2024-01-03T00:00:00.000Z',
    updatedAt: '2024-01-03T00:00:00.000Z',
  };

  it('demotion (ADMIN -> REVIEWER) forces one global sign-out and runs role+DynamoDB updates in order', async () => {
    mockedGetUserById.mockResolvedValue(adminTarget);
    mockedUpdateCognitoUserRole.mockResolvedValue(undefined);
    mockedGlobalSignOutCognitoUser.mockResolvedValue(undefined);
    mockedUpdateUser.mockResolvedValue({
      ...adminTarget,
      role: 'REVIEWER',
      updatedAt: '2024-01-15T00:00:00.000Z',
    });

    const event = createEvent({
      method: 'PATCH',
      path: '/admin/users/user-003',
      pathParameters: { userId: 'user-003' },
      body: JSON.stringify({ role: 'REVIEWER' }),
    });
    const result = await updateUserHandler(event);

    expect(result.statusCode).toBe(200);
    // Sign-out fires exactly once for the target email.
    expect(mockedGlobalSignOutCognitoUser).toHaveBeenCalledTimes(1);
    expect(mockedGlobalSignOutCognitoUser).toHaveBeenCalledWith('target@example.com');
    // Role update and DynamoDB persist also run.
    expect(mockedUpdateCognitoUserRole).toHaveBeenCalledWith('target@example.com', 'REVIEWER');
    expect(mockedUpdateUser).toHaveBeenCalledWith('user-003', {
      role: 'REVIEWER',
      isActive: undefined,
    });
    // Order: updateCognitoUserRole -> globalSignOutCognitoUser -> updateUser.
    const roleOrder = mockedUpdateCognitoUserRole.mock.invocationCallOrder[0];
    const signOutOrder = mockedGlobalSignOutCognitoUser.mock.invocationCallOrder[0];
    const updateOrder = mockedUpdateUser.mock.invocationCallOrder[0];
    expect(roleOrder).toBeLessThan(signOutOrder);
    expect(signOutOrder).toBeLessThan(updateOrder);
  });

  it('promotion (REVIEWER -> TEAM_LEADER) forces a single global sign-out for the target email', async () => {
    mockedGetUserById.mockResolvedValue(sampleUsers[0]); // REVIEWER
    mockedUpdateCognitoUserRole.mockResolvedValue(undefined);
    mockedGlobalSignOutCognitoUser.mockResolvedValue(undefined);
    mockedUpdateUser.mockResolvedValue({
      ...sampleUsers[0],
      role: 'TEAM_LEADER',
      updatedAt: '2024-01-15T00:00:00.000Z',
    });

    const event = createEvent({
      method: 'PATCH',
      path: '/admin/users/user-001',
      pathParameters: { userId: 'user-001' },
      body: JSON.stringify({ role: 'TEAM_LEADER' }),
    });
    const result = await updateUserHandler(event);

    expect(result.statusCode).toBe(200);
    expect(mockedGlobalSignOutCognitoUser).toHaveBeenCalledTimes(1);
    expect(mockedGlobalSignOutCognitoUser).toHaveBeenCalledWith('reviewer@example.com');
    expect(mockedUpdateCognitoUserRole).toHaveBeenCalledWith('reviewer@example.com', 'TEAM_LEADER');
  });

  it('does not sign out when the requested role equals the existing role', async () => {
    mockedGetUserById.mockResolvedValue(sampleUsers[0]); // REVIEWER
    mockedUpdateUser.mockResolvedValue({
      ...sampleUsers[0],
      updatedAt: '2024-01-15T00:00:00.000Z',
    });

    const event = createEvent({
      method: 'PATCH',
      path: '/admin/users/user-001',
      pathParameters: { userId: 'user-001' },
      body: JSON.stringify({ role: 'REVIEWER' }),
    });
    const result = await updateUserHandler(event);

    expect(result.statusCode).toBe(200);
    // No actual role change -> neither role update nor sign-out should fire.
    expect(mockedUpdateCognitoUserRole).not.toHaveBeenCalled();
    expect(mockedGlobalSignOutCognitoUser).not.toHaveBeenCalled();
  });

  it('does not sign out when role is unspecified (isActive: true only on an active user)', async () => {
    mockedGetUserById.mockResolvedValue(sampleUsers[0]); // already active
    mockedUpdateUser.mockResolvedValue({
      ...sampleUsers[0],
      updatedAt: '2024-01-15T00:00:00.000Z',
    });

    const event = createEvent({
      method: 'PATCH',
      path: '/admin/users/user-001',
      pathParameters: { userId: 'user-001' },
      body: JSON.stringify({ isActive: true }),
    });
    const result = await updateUserHandler(event);

    expect(result.statusCode).toBe(200);
    expect(mockedGlobalSignOutCognitoUser).not.toHaveBeenCalled();
    expect(mockedUpdateCognitoUserRole).not.toHaveBeenCalled();
  });

  it('signs out only once when a role change and deactivation are requested together', async () => {
    mockedGetUserById.mockResolvedValue(adminTarget); // ADMIN, active
    mockedUpdateCognitoUserRole.mockResolvedValue(undefined);
    mockedGlobalSignOutCognitoUser.mockResolvedValue(undefined);
    mockedDisableCognitoUser.mockResolvedValue(undefined);
    mockedUpdateUser.mockResolvedValue({
      ...adminTarget,
      role: 'REVIEWER',
      isActive: false,
      updatedAt: '2024-01-15T00:00:00.000Z',
    });

    const event = createEvent({
      method: 'PATCH',
      path: '/admin/users/user-003',
      pathParameters: { userId: 'user-003' },
      body: JSON.stringify({ role: 'REVIEWER', isActive: false }),
    });
    const result = await updateUserHandler(event);

    expect(result.statusCode).toBe(200);
    // The deactivation branch owns the sign-out; the role-change branch must
    // not add a second one (invalidateForRoleChange === false).
    expect(mockedGlobalSignOutCognitoUser).toHaveBeenCalledTimes(1);
    expect(mockedGlobalSignOutCognitoUser).toHaveBeenCalledWith('target@example.com');
    expect(mockedDisableCognitoUser).toHaveBeenCalledTimes(1);
    expect(mockedDisableCognitoUser).toHaveBeenCalledWith('target@example.com');
    expect(mockedUpdateCognitoUserRole).toHaveBeenCalledWith('target@example.com', 'REVIEWER');
  });

  it('returns a 500 with ROLE_CHANGE_SESSION_INVALIDATION_FAILED when sign-out fails after a role change', async () => {
    mockedGetUserById.mockResolvedValue(adminTarget);
    mockedUpdateCognitoUserRole.mockResolvedValue(undefined);
    mockedGlobalSignOutCognitoUser.mockRejectedValue(new Error('Cognito sign-out timeout'));

    const event = createEvent({
      method: 'PATCH',
      path: '/admin/users/user-003',
      pathParameters: { userId: 'user-003' },
      body: JSON.stringify({ role: 'REVIEWER' }),
    });
    const result = await updateUserHandler(event);

    expect(result.statusCode).toBe(500);
    const body = JSON.parse(result.body as string);
    expect(body.error.code).toBe('INTERNAL_ERROR');
    expect(body.error.errorCode).toBe('ROLE_CHANGE_SESSION_INVALIDATION_FAILED');
    expect(body.error.message).toContain('Failed to invalidate existing sessions');
    // DynamoDB persist and audit must not run after the partial failure.
    expect(mockedUpdateUser).not.toHaveBeenCalled();
    expect(mockedRecordAuditLog).not.toHaveBeenCalled();
  });

  it('records sessionInvalidated: true alongside previousValue/newValue in the audit metadata', async () => {
    mockedGetUserById.mockResolvedValue(adminTarget); // ADMIN
    mockedUpdateCognitoUserRole.mockResolvedValue(undefined);
    mockedGlobalSignOutCognitoUser.mockResolvedValue(undefined);
    mockedUpdateUser.mockResolvedValue({
      ...adminTarget,
      role: 'REVIEWER',
      updatedAt: '2024-01-15T00:00:00.000Z',
    });

    const event = createEvent({
      method: 'PATCH',
      path: '/admin/users/user-003',
      pathParameters: { userId: 'user-003' },
      body: JSON.stringify({ role: 'REVIEWER' }),
    });
    const result = await updateUserHandler(event);

    expect(result.statusCode).toBe(200);
    expect(mockedRecordAuditLog).toHaveBeenCalledTimes(1);
    const auditArg = mockedRecordAuditLog.mock.calls[0][0];
    expect(auditArg.operationType).toBe('USER_MANAGEMENT');
    expect(auditArg.metadata).toMatchObject({
      sessionInvalidated: true,
      newValue: 'REVIEWER',
      previousValue: 'ADMIN',
    });
    expect(auditArg.metadata).toHaveProperty('resourceName', adminTarget.displayName);
  });

  it('omits resourceName but still succeeds when no label is available and lookup fails', async () => {
    mockedGetUserById.mockResolvedValue({
      ...adminTarget,
      displayName: '',
      email: '',
    });
    mockedUpdateUser.mockResolvedValue({
      ...adminTarget,
      displayName: '',
      email: '',
      isActive: false,
    });
    mockedGlobalSignOutCognitoUser.mockResolvedValue(undefined);
    mockedDisableCognitoUser.mockResolvedValue(undefined);
    // Fallback lookup (getUserById inside the name service) fails.
    mockedGetUserById.mockResolvedValueOnce({ ...adminTarget, displayName: '', email: '' });
    mockedGetUserById.mockRejectedValueOnce(new Error('ddb down'));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const result = await updateUserHandler(
      createEvent({
        method: 'PATCH',
        path: '/admin/users/user-003',
        pathParameters: { userId: 'user-003' },
        body: JSON.stringify({ isActive: false }),
      })
    );

    expect(result.statusCode).toBe(200);
    expect(mockedRecordAuditLog).toHaveBeenCalledTimes(1);
    expect(mockedRecordAuditLog.mock.calls[0][0].metadata).not.toHaveProperty('resourceName');
    errSpy.mockRestore();
  });
});
