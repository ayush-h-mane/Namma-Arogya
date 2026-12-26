import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AmplifyAuthGateway, AuthGatewayError } from "./amplifyAuth.js";

const mockCreateUser = vi.fn();
const mockCreateServerAdmin = vi.fn(() => ({
  createUser: mockCreateUser,
  revokeUserSessions: vi.fn(),
  updateUser: vi.fn(),
  deleteUser: vi.fn(),
}));

vi.mock("@aws-amplifygen3/auth-js/server", () => ({
  createServerAdmin: (...args: unknown[]) => mockCreateServerAdmin(...args),
  createServerAuth: vi.fn(),
}));

describe("AmplifyAuthGateway.provisionVerifiedUser", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("unwraps { data: { user } } from createServerAdmin.createUser and forwards AWS region", async () => {
    mockCreateUser.mockResolvedValue({
      data: {
        user: {
          id: "usr-doc-001",
          email: "Dr.Tejaswini@example.org",
          name: "Dr. Tejaswini Y",
          emailVerified: true,
        },
      },
      error: null,
    });

    const gateway = new AmplifyAuthGateway({
      backendUrl: "https://example.backend.amplify.app",
      publishableKey: "pk_test_123",
      region: "ap-south-1",
    });

    const result = await gateway.provisionVerifiedUser({
      email: "Dr.Tejaswini@example.org",
      password: "ValidPassword#2026",
      fullName: "Dr. Tejaswini Y",
    });

    expect(mockCreateServerAdmin).toHaveBeenCalledWith({
      baseUrl: "https://example.backend.amplify.app/auth",
      region: "ap-south-1",
    });
    expect(result).toEqual({
      user: {
        id: "usr-doc-001",
        email: "dr.tejaswini@example.org",
        name: "Dr. Tejaswini Y",
        emailVerified: true,
      },
      created: true,
    });
  });

  it("maps 409 USER_ALREADY_EXISTS admin errors to EMAIL_ALREADY_REGISTERED without calling fallback signup", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    mockCreateUser.mockResolvedValue({
      data: { user: null },
      error: {
        status: 409,
        code: "USER_ALREADY_EXISTS",
        message: "User already exists",
      },
    });

    const gateway = new AmplifyAuthGateway({
      backendUrl: "https://example.backend.amplify.app",
      publishableKey: "pk_test_123",
      region: "ap-south-1",
    });

    await expect(
      gateway.provisionVerifiedUser({
        email: "existing@example.org",
        password: "ValidPassword#2026",
        fullName: "Existing Clinician",
      }),
    ).rejects.toMatchObject({
      name: "AuthGatewayError",
      statusCode: 409,
      code: "EMAIL_ALREADY_REGISTERED",
    } satisfies Partial<AuthGatewayError>);

    expect(fetchSpy).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("maps 400 PASSWORD_TOO_SHORT admin errors to 422 VALIDATION_ERROR", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockCreateUser.mockResolvedValue({
      data: { user: null },
      error: {
        status: 400,
        code: "PASSWORD_TOO_SHORT",
        message: "Password too short",
      },
    });

    const gateway = new AmplifyAuthGateway({
      backendUrl: "https://example.backend.amplify.app",
      publishableKey: "pk_test_123",
      region: "ap-south-1",
    });

    await expect(
      gateway.provisionVerifiedUser({
        email: "doc@example.org",
        password: "short",
        fullName: "Short Password",
      }),
    ).rejects.toMatchObject({
      statusCode: 422,
      code: "VALIDATION_ERROR",
    });
    warnSpy.mockRestore();
  });

  it("falls back to /auth/sign-up/email when admin createUser fails with 403 SigV4/permission error", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockCreateUser.mockResolvedValue({
      data: { user: null },
      error: {
        status: 403,
        code: "FORBIDDEN",
        message: "Forbidden",
      },
    });

    const fetchSpy = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          user: {
            id: "usr-fallback-001",
            email: "nurse.kavya@example.org",
            name: "Kavya Nurse",
            emailVerified: false,
          },
        }),
        {
          status: 200,
          headers: {
            "content-type": "application/json",
            "set-cookie": "__Host-amplifygen3.session_token=ignoreme; Path=/; HttpOnly; Secure",
          },
        },
      ),
    );
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const gateway = new AmplifyAuthGateway({
      backendUrl: "https://example.backend.amplify.app",
      publishableKey: "pk_test_123",
      region: "ap-south-1",
    });

    const result = await gateway.provisionVerifiedUser({
      email: "nurse.kavya@example.org",
      password: "ValidPassword#2026",
      fullName: "Kavya Nurse",
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0]?.[0]).toBe(
      "https://example.backend.amplify.app/auth/sign-up/email",
    );
    expect(result).toEqual({
      user: {
        id: "usr-fallback-001",
        email: "nurse.kavya@example.org",
        name: "Kavya Nurse",
        emailVerified: false,
      },
      created: true,
    });
    warnSpy.mockRestore();
  });
});
