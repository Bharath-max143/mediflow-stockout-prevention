import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const IGNORED_DIRS = new Set(['node_modules', 'dist', 'coverage', '.git', '.aistudio']);
const FORBIDDEN_COMMITTED_FILES = new Set([
  '.env',
  '.env.local',
  '.env.production',
  'data/mediflow-state.json',
  'data/mediflow-users.json',
]);

const SECRET_PATTERNS = [
  { name: 'Google API Key', regex: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { name: 'OpenAI / Generic Secret Key', regex: /\bsk-[A-Za-z0-9]{20,}\b/g },
  { name: 'Private Key Block', regex: /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/g },
  { name: 'GitHub Personal Access Token', regex: /\bgh[pousr]_[A-Za-z0-9]{30,}\b/g },
  { name: 'AWS Access Key ID', regex: /\bAKIA[0-9A-Z]{16}\b/g },
];

const findings = [];

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    const rel = path.relative(ROOT, full).replace(/\\/g, '/');

    if (entry.isDirectory()) {
      walk(full);
      continue;
    }

    // Warn if runtime secret/db files exist (ensure they are ignored in .gitignore)
    if (FORBIDDEN_COMMITTED_FILES.has(rel)) {
      const gitignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
      const covered =
        (rel.startsWith('.env') && gitignore.includes('.env*')) ||
        (rel.startsWith('data/') && gitignore.includes('data/*.json'));
      if (!covered) {
        findings.push(`Unignored sensitive runtime file: ${rel}`);
      }
      continue;
    }

    if (/\.(png|jpg|jpeg|gif|ico|woff2?|pdf|lock)$/i.test(entry.name)) continue;
    if (entry.name === 'package-lock.json') continue;
    if (rel === 'scripts/secret-scan.mjs') continue;

    let content;
    try {
      content = fs.readFileSync(full, 'utf8');
    } catch {
      continue;
    }

    for (const pat of SECRET_PATTERNS) {
      pat.regex.lastIndex = 0;
      if (pat.regex.test(content)) {
        findings.push(`Potential ${pat.name} detected in ${rel}`);
      }
    }
  }
}

walk(ROOT);

if (findings.length > 0) {
  console.error('\n[SECRET SCAN FAILED] Potential secrets or unignored sensitive files found:');
  for (const f of findings) {
    console.error(`  - ${f}`);
  }
  process.exit(1);
}

console.log('[SECRET SCAN PASSED] Zero hardcoded credentials or unignored sensitive files detected.');
