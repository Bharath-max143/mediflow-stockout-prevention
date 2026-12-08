import 'dotenv/config';
import crypto from 'node:crypto';
import { OperatorAuthService } from '../server/security/auth.ts';

/**
 * Opt-in local demonstration account seeder for hackathon evaluators.
 *
 * Security safeguards:
 * - Never executes automatically at server startup.
 * - Refuses to run when NODE_ENV === 'production'.
 * - Requires explicit `--local-demo` CLI flag.
 * - Reads passwords from environment variables (DEMO_ADMIN_PASSWORD, DEMO_APPROVER_PASSWORD,
 *   DEMO_ANALYST_PASSWORD) or generates strong ephemeral random passwords printed once to stdout.
 */
function main(): void {
  if (process.env.NODE_ENV === 'production') {
    console.error('Refusing to seed local demo accounts when NODE_ENV=production.');
    process.exit(1);
  }
  if (!process.argv.includes('--local-demo')) {
    console.error('Usage: npx tsx scripts/seed-demo-users.ts --local-demo');
    console.error('Explicit --local-demo flag is required so demo accounts are never created unintentionally.');
    process.exit(1);
  }

  const genPass = (prefix: string) => `${prefix}-${crypto.randomBytes(6).toString('hex')}`;
  const accounts = [
    {
      username: 'admin',
      displayName: 'Dr. Meera Nair (Local Demo Admin)',
      role: 'admin' as const,
      password: process.env.DEMO_ADMIN_PASSWORD?.trim() || genPass('Admin'),
    },
    {
      username: 'approver',
      displayName: 'Dr. Arjun Rao (Local Demo Approver)',
      role: 'approver' as const,
      password: process.env.DEMO_APPROVER_PASSWORD?.trim() || genPass('Appr'),
    },
    {
      username: 'analyst',
      displayName: 'Priya Sharma (Local Demo Analyst)',
      role: 'analyst' as const,
      password: process.env.DEMO_ANALYST_PASSWORD?.trim() || genPass('Anly'),
    },
  ];

  const service = new OperatorAuthService({ persistToDisk: true });
  console.log('\nMediFlow AI — Local Demonstration Operator Accounts (scrypt hashed in data/mediflow-users.json)');
  console.log('-------------------------------------------------------------------------------------------------');
  for (const acc of accounts) {
    const res = service.createUserInternal(acc);
    if (res.ok) {
      console.log(`CREATED  username=${acc.username.padEnd(10)} role=${acc.role.padEnd(9)} password=${acc.password}`);
    } else if (res.status === 409) {
      console.log(`EXISTS   username=${acc.username.padEnd(10)} role=${acc.role.padEnd(9)} (unchanged)`);
    } else {
      console.error(`FAILED   username=${acc.username}: ${res.error}`);
    }
  }
  console.log('-------------------------------------------------------------------------------------------------');
  console.log('Note: data/mediflow-users.json is excluded from Git via .gitignore. Never commit local credentials.\n');
}

main();
