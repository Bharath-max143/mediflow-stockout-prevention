import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { OperatorRole } from '../../src/shared/types.ts';

const OperatorRoleSchema = z.enum(['admin', 'approver', 'analyst', 'demo_evaluator']);

const StoredOperatorUserSchema = z.object({
  id: z.string().min(1),
  username: z.string().min(1),
  displayName: z.string().min(1),
  role: OperatorRoleSchema,
  salt: z.string().min(1),
  passwordHash: z.string().min(1),
  createdAt: z.string().min(1),
});

const TokenPayloadSchema = z.object({
  userId: z.string().min(1),
  username: z.string().min(1),
  operatorName: z.string().min(1),
  role: OperatorRoleSchema,
  isDemo: z.boolean().optional(),
  demoSessionId: z.string().optional(),
  jti: z.string().min(1),
  issuedAt: z.number(),
  expiresAt: z.number(),
});

export interface StoredOperatorUser {
  id: string;
  username: string;
  displayName: string;
  role: OperatorRole;
  salt: string;
  passwordHash: string;
  createdAt: string;
}

export interface AuthenticatedOperator {
  userId: string;
  username: string;
  operatorName: string;
  role: OperatorRole;
  isDemo?: boolean;
  demoSessionId?: string;
  jti: string;
  issuedAt: number;
  expiresAt: number;
}

export interface AuthSystemStatus {
  hasAdminAccount: boolean;
  bootstrapSecretConfigured: boolean;
  envAdminPasscodeConfigured: boolean;
  userCount: number;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const USERS_FILE = path.resolve(DATA_DIR, 'mediflow-users.json');

// Ephemeral HMAC key fallback when SESSION_SECRET is unset (never persisted to disk or .env.example)
const SESSION_SECRET =
  process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16
    ? process.env.SESSION_SECRET
    : crypto.randomBytes(32).toString('hex');

const TOKEN_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours
const DEMO_TOKEN_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours for isolated evaluator sandboxes
const SCRYPT_KEYLEN = 64;
const DEMO_SESSION_ID_REGEX = /^DEMO-[A-F0-9]{16}$/;

function sha256Buffer(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

export function constantTimeEqualStrings(a: string, b: string): boolean {
  return crypto.timingSafeEqual(sha256Buffer(a), sha256Buffer(b));
}

export function hashPasswordScrypt(password: string, salt?: string): { salt: string; hash: string } {
  const actualSalt = salt ?? crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, actualSalt, SCRYPT_KEYLEN).toString('hex');
  return { salt: actualSalt, hash: derived };
}

export function verifyPasswordScrypt(password: string, salt: string, expectedHash: string): boolean {
  const actual = crypto.scryptSync(password, salt, SCRYPT_KEYLEN);
  const expected = Buffer.from(expectedHash, 'hex');
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

export function sanitizeAuthText(input: unknown): string {
  if (typeof input !== 'string') return '';
  let out = '';
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    const ch = input[i];
    if (code >= 0x20 && code !== 0x7f && ch !== '<' && ch !== '>') {
      out += ch;
    }
  }
  return out.trim();
}

export class OperatorAuthService {
  private users: StoredOperatorUser[] = [];
  private revokedJtis = new Set<string>();
  private persistToDisk: boolean;
  private usersFilePath: string;

  constructor(options?: { persistToDisk?: boolean; usersFilePath?: string }) {
    this.persistToDisk = options?.persistToDisk ?? process.env.NODE_ENV !== 'test';
    this.usersFilePath = options?.usersFilePath ?? USERS_FILE;
    if (this.persistToDisk) {
      this.loadUsers();
    }
  }

  private loadUsers(): void {
    try {
      const baseDir = path.dirname(this.usersFilePath);
      if (!this.usersFilePath.startsWith(baseDir + path.sep)) return;
      if (fs.existsSync(this.usersFilePath)) {
        const raw: unknown = JSON.parse(fs.readFileSync(this.usersFilePath, 'utf8'));
        const validated = z.array(StoredOperatorUserSchema).safeParse(raw);
        if (validated.success) {
          this.users = validated.data;
        }
      }
    } catch {
      this.users = [];
    }
  }

  private saveUsers(): void {
    if (!this.persistToDisk) return;
    try {
      const baseDir = path.dirname(this.usersFilePath);
      if (!this.usersFilePath.startsWith(baseDir + path.sep)) return;
      if (!fs.existsSync(baseDir)) {
        fs.mkdirSync(baseDir, { recursive: true });
      }
      const tmp = `${this.usersFilePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.users, null, 2), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmp, this.usersFilePath);
    } catch {
      // Non-fatal in read-only runtimes
    }
  }

  public clearForTests(): void {
    this.users = [];
    this.revokedJtis.clear();
  }

  public getStatus(): AuthSystemStatus {
    const setupSecret = process.env.ADMIN_SETUP_SECRET?.trim() ?? '';
    const adminPasscode = process.env.ADMIN_PASSCODE?.trim() ?? '';
    const hasStoredAdmin = this.users.some((u) => u.role === 'admin');
    return {
      hasAdminAccount: hasStoredAdmin || adminPasscode.length >= 8,
      bootstrapSecretConfigured: setupSecret.length >= 12,
      envAdminPasscodeConfigured: adminPasscode.length >= 8,
      userCount: this.users.length,
    };
  }

  public listUsersPublic(): Array<{
    id: string;
    username: string;
    displayName: string;
    role: OperatorRole;
    createdAt: string;
  }> {
    return this.users.map((u) => ({
      id: u.id,
      username: u.username,
      displayName: u.displayName,
      role: u.role,
      createdAt: u.createdAt,
    }));
  }

  /**
   * First-run administrator bootstrap strictly protected by server-side ADMIN_SETUP_SECRET.
   * Never allows an unauthenticated public visitor to claim admin privileges.
   */
  public bootstrapAdmin(params: {
    username: string;
    password: string;
    displayName: string;
    setupSecret: string;
  }): { ok: true; user: StoredOperatorUser } | { ok: false; status: number; error: string } {
    const configuredSecret = process.env.ADMIN_SETUP_SECRET?.trim() ?? '';
    if (configuredSecret.length < 12) {
      return {
        ok: false,
        status: 503,
        error:
          'First-run admin bootstrap is locked. Configure ADMIN_SETUP_SECRET (min 12 chars) or ADMIN_PASSCODE on the server environment before initializing an administrator.',
      };
    }

    if (this.users.some((u) => u.role === 'admin')) {
      return {
        ok: false,
        status: 409,
        error: 'An administrator account already exists. Sign in as an admin to provision additional accounts.',
      };
    }

    if (!constantTimeEqualStrings(params.setupSecret, configuredSecret)) {
      return {
        ok: false,
        status: 403,
        error: 'Invalid server setup secret. Administrator initialization denied.',
      };
    }

    return this.createUserInternal({
      username: params.username,
      password: params.password,
      displayName: params.displayName,
      role: 'admin',
    });
  }

  public createUserInternal(params: {
    username: string;
    password: string;
    displayName: string;
    role: OperatorRole;
  }): { ok: true; user: StoredOperatorUser } | { ok: false; status: number; error: string } {
    const cleanUsername = sanitizeAuthText(params.username).toLowerCase();
    const cleanDisplay = sanitizeAuthText(params.displayName) || cleanUsername;
    if (!/^[a-z0-9._-]{3,32}$/.test(cleanUsername)) {
      return {
        ok: false,
        status: 400,
        error: 'Username must be 3-32 lowercase alphanumeric characters (., _, - allowed).',
      };
    }
    if (params.password.length < 8 || params.password.length > 128) {
      return {
        ok: false,
        status: 400,
        error: 'Password must be between 8 and 128 characters.',
      };
    }
    if (this.users.some((u) => u.username === cleanUsername)) {
      return {
        ok: false,
        status: 409,
        error: `Username "${cleanUsername}" already exists.`,
      };
    }

    const { salt, hash } = hashPasswordScrypt(params.password);
    const user: StoredOperatorUser = {
      id: `USR-${crypto.randomBytes(6).toString('hex').toUpperCase()}`,
      username: cleanUsername,
      displayName: cleanDisplay,
      role: params.role,
      salt,
      passwordHash: hash,
      createdAt: new Date().toISOString(),
    };
    this.users.push(user);
    this.saveUsers();
    return { ok: true, user };
  }

  public authenticate(
    username: string,
    password: string
  ): { ok: true; token: string; session: AuthenticatedOperator } | { ok: false; error: string } {
    const cleanUsername = sanitizeAuthText(username).toLowerCase();
    if (!cleanUsername || !password) {
      return { ok: false, error: 'Username and password are required.' };
    }

    // 1. Check server-configured ADMIN_PASSCODE override for "admin"
    const envPasscode = process.env.ADMIN_PASSCODE?.trim() ?? '';
    if (cleanUsername === 'admin' && envPasscode.length >= 8) {
      if (constantTimeEqualStrings(password, envPasscode)) {
        return this.issueToken({
          userId: 'ENV-ADMIN',
          username: 'admin',
          operatorName: 'System Administrator',
          role: 'admin',
        });
      }
      // If ADMIN_PASSCODE is configured, it overrides stored admin password for username "admin"
      return { ok: false, error: 'Invalid credentials.' };
    }

    // 2. Check stored scrypt-hashed operator accounts (role comes strictly from server store)
    const user = this.users.find((u) => u.username === cleanUsername);
    if (!user) {
      // Perform dummy scrypt check to mitigate username enumeration timing
      hashPasswordScrypt(password, '00000000000000000000000000000000');
      return { ok: false, error: 'Invalid credentials.' };
    }

    const valid = verifyPasswordScrypt(password, user.salt, user.passwordHash);
    if (!valid) {
      return { ok: false, error: 'Invalid credentials.' };
    }

    return this.issueToken({
      userId: user.id,
      username: user.username,
      operatorName: user.displayName,
      role: user.role,
    });
  }

  /**
   * Issues a backend-authenticated, time-limited, sandbox-isolated evaluator token.
   * Role is strictly hardcoded to "demo_evaluator" on the server and never exposes admin credentials.
   */
  public issueDemoSession(evaluatorName?: string): {
    ok: true;
    token: string;
    session: AuthenticatedOperator;
  } {
    const demoSessionId = `DEMO-${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
    const shortTag = demoSessionId.slice(-4);
    const cleanName = sanitizeAuthText(evaluatorName ?? '');
    const displayName = cleanName.length >= 2 ? cleanName.slice(0, 40) : `Evaluator Demo #${shortTag}`;

    return this.issueToken(
      {
        userId: demoSessionId,
        username: demoSessionId.toLowerCase(),
        operatorName: displayName,
        role: 'demo_evaluator',
        isDemo: true,
        demoSessionId,
      },
      DEMO_TOKEN_TTL_MS
    );
  }

  private issueToken(
    identity: {
      userId: string;
      username: string;
      operatorName: string;
      role: OperatorRole;
      isDemo?: boolean;
      demoSessionId?: string;
    },
    ttlMs = TOKEN_TTL_MS
  ): { ok: true; token: string; session: AuthenticatedOperator } {
    const now = Date.now();
    const session: AuthenticatedOperator = {
      ...identity,
      jti: crypto.randomBytes(12).toString('hex'),
      issuedAt: now,
      expiresAt: now + ttlMs,
    };
    const payload = Buffer.from(JSON.stringify(session), 'utf8').toString('base64url');
    const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
    return { ok: true, token: `${payload}.${sig}`, session };
  }

  public verifyToken(token: string | undefined): AuthenticatedOperator | null {
    if (!token || !token.includes('.')) return null;
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [payload, sig] = parts;
    if (!payload || !sig) return null;

    const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }

    try {
      const raw: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      const validated = TokenPayloadSchema.safeParse(raw);
      if (!validated.success) return null;
      const parsed = validated.data;

      if (parsed.role === 'demo_evaluator') {
        if (
          parsed.isDemo !== true ||
          typeof parsed.demoSessionId !== 'string' ||
          !DEMO_SESSION_ID_REGEX.test(parsed.demoSessionId)
        ) {
          return null;
        }
      } else if (parsed.isDemo === true || parsed.demoSessionId !== undefined) {
        return null;
      }
      if (Date.now() > parsed.expiresAt || this.revokedJtis.has(parsed.jti)) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  public revokeToken(token: string | undefined): boolean {
    const session = this.verifyToken(token);
    if (!session) return false;
    this.revokedJtis.add(session.jti);
    return true;
  }
}

export const authService = new OperatorAuthService();
