/**
 * Codebase rules that are easy to break by accident and expensive to find
 * later. Each one explains itself in its failure message.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '..');

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) out.push(...sourceFiles(p));
    else if (/\.(ts|tsx)$/.test(name) && !name.endsWith('.test.ts')) out.push(p);
  }
  return out;
}

describe('conventions', () => {
  it('never calls db.transaction directly (use `transaction` from @/db)', () => {
    const offenders = [...sourceFiles(path.join(ROOT, 'lib')), ...sourceFiles(path.join(ROOT, 'app'))]
      // lib/client is browser code; its `db.transaction` is IndexedDB's.
      .filter((f) => !f.includes(`${path.sep}lib${path.sep}client${path.sep}`))
      .filter((f) => /\bdb\.transaction\(/.test(readFileSync(f, 'utf8')))
      .map((f) => path.relative(ROOT, f));
    expect(
      offenders,
      'libsql drops busy_timeout after db.transaction(); the helper restores it',
    ).toEqual([]);
  });
});

describe('server and client code', () => {
  // On the server, everything a 'use client' file exports is a stand-in that can
  // be rendered but not called. Calling one compiles, passes typecheck and only
  // fails when the page is opened ("x is not a function").
  it('server files never import plain functions from a "use client" file', () => {
    const isClient = (f: string) => /^\s*(?:\/\*[\s\S]*?\*\/\s*)?['"]use client['"]/.test(readFileSync(f, 'utf8'));
    const files = ['app', 'components', 'lib'].flatMap((d) => sourceFiles(path.join(ROOT, d)));
    const known = new Set(files);
    const resolve = (from: string, spec: string) => {
      const base = spec.startsWith('@/') ? path.join(ROOT, spec.slice(2)) : spec.startsWith('.') ? path.join(path.dirname(from), spec) : null;
      return base ? ['.ts', '.tsx', '/index.ts', '/index.tsx'].map((e) => path.normalize(base + e)).find((f) => known.has(f)) : undefined;
    };
    const offenders: string[] = [];
    for (const f of files) {
      if (isClient(f)) continue;
      for (const [, names, spec] of readFileSync(f, 'utf8').matchAll(/import\s+\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g)) {
        const target = resolve(f, spec);
        if (!target || !isClient(target)) continue;
        // Components start with a capital; anything else is a function or value.
        const plain = names.split(',').map((n) => n.trim()).filter((n) => /^[a-z]/.test(n) && !n.startsWith('type '));
        if (plain.length) offenders.push(`${path.relative(ROOT, f)}: ${plain.join(', ')} from ${path.relative(ROOT, target)}`);
      }
    }
    // Files used only by client components are bundled as client code, so a hit
    // there is harmless, but moving the function to lib/domain is still right.
    expect(offenders, 'move the function to a file without "use client", e.g. lib/domain').toEqual([]);
  });
});

describe('permissions', () => {
  // Access is decided by capabilities (lib/domain/permissions.ts), never by
  // comparing role names in feature code. Allowed: the permissions module,
  // the last-admin guard in users.ts, tests and seed data.
  it('has no direct role comparisons outside the permission module', () => {
    const allowed = [/lib\/domain\/permissions\.ts$/, /lib\/data\/users\.ts$/, /\.test\.ts$/, /db\/seed\.ts$/];
    const offenders: string[] = [];
    for (const f of ["lib", "app", "components", "db"].flatMap((d) => sourceFiles(path.join(ROOT, d)))) {
      if (allowed.some((a) => a.test(f))) continue;
      const src = readFileSync(f, 'utf8');
      if (/\.role\s*[!=]==\s*'(admin|manager|family|worker|guest|renter)'/.test(src)) offenders.push(path.relative(ROOT, f));
    }
    expect(offenders).toEqual([]);
  });
});

describe('redesign ratchets', () => {
  const ui = () => ['app', 'components'].flatMap((d) => sourceFiles(path.join(ROOT, d))).filter((f) => f.endsWith('.tsx'));

  it('uses in-app dialogs, never the browser prompt/confirm boxes', () => {
    const offenders = ui()
      .filter((f) => !f.endsWith(path.join('components', 'ui', 'dialogs.tsx'))) // the replacement itself
      .filter((f) => /(?<![.\w])(window\.)?(confirm|prompt|alert)\(/.test(readFileSync(f, 'utf8')));
    expect(offenders.map((f) => path.relative(ROOT, f)), 'use useDialogs() from components/ui').toEqual([]);
  });

  // Inline styles are being replaced by CSS modules screen by screen. This
  // number may only go down: lower it when you remove some.
  const INLINE_STYLE_LIMIT = 28;
  it(`has at most ${INLINE_STYLE_LIMIT} inline style blocks`, () => {
    const n = ui().reduce((sum, f) => sum + (readFileSync(f, 'utf8').match(/style=\{\{/g)?.length ?? 0), 0);
    expect(n).toBeLessThanOrEqual(INLINE_STYLE_LIMIT);
  });
});

/**
 * People who set a bigger font size or display size on their phone must get
 * a bigger, still-usable app. Text sized in px ignores the phone's font
 * setting, and a viewport that blocks zooming takes pinch-zoom away.
 */
describe('scales with the phone’s text and display size', () => {
  function cssFiles(dir: string): string[] {
    const out: string[] = [];
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name.startsWith('.')) continue;
      const p = path.join(dir, name);
      if (statSync(p).isDirectory()) out.push(...cssFiles(p));
      else if (name.endsWith('.css')) out.push(p);
    }
    return out;
  }
  const css = () => ['app', 'components'].flatMap((d) => cssFiles(path.join(ROOT, d)));

  it('sizes text in rem or em, never px', () => {
    const offenders = css().flatMap((f) =>
      readFileSync(f, 'utf8').split('\n')
        .map((line, i) => ({ line, i }))
        .filter(({ line }) => /font-size:\s*[\d.]+px|font:\s*(\d{3}\s+)?[\d.]+px|--text-[a-z0-9]+:\s*[\d.]+px/.test(line))
        .map(({ i }) => `${path.relative(ROOT, f)}:${i + 1}`),
    );
    expect(offenders, 'use the --text-* tokens (rem) so the phone’s font size applies').toEqual([]);
  });

  it('never sets a numeric fontSize in an inline style', () => {
    const offenders = ['app', 'components'].flatMap((d) => sourceFiles(path.join(ROOT, d)))
      .filter((f) => f.endsWith('.tsx') && /fontSize:\s*\d/.test(readFileSync(f, 'utf8')));
    expect(offenders.map((f) => path.relative(ROOT, f)), 'a number means px; use a rem string or a class').toEqual([]);
  });

  it('never stops people zooming', () => {
    const layout = readFileSync(path.join(ROOT, 'app', 'layout.tsx'), 'utf8');
    expect(layout).not.toMatch(/maximumScale|userScalable|user-scalable|maximum-scale/);
    const all = css().map((f) => readFileSync(f, 'utf8')).join('\n');
    expect(all, 'text-size-adjust: none blocks browser text scaling').not.toMatch(/text-size-adjust:\s*none/);
  });

  it('applies "Larger text" as a percentage, so it multiplies the phone’s own setting', () => {
    const tokens = readFileSync(path.join(ROOT, 'app', 'tokens.css'), 'utf8');
    expect(tokens).toMatch(/html\[data-text="lg"\]\s*\{\s*font-size:\s*\d+(\.\d+)?%/);
  });
});

/**
 * Every table the restore reads must also be written by the JSON export.
 * The export route names each table twice (where it's fetched, and in the
 * backup object), and it's easy to add one and forget the other.
 */
describe('backups', () => {
  it('exports every table the restore puts back', () => {
    const restore = readFileSync(path.join(ROOT, 'lib', 'data', 'restore.ts'), 'utf8');
    const exp = readFileSync(path.join(ROOT, 'app', 'api', 'data', 'export', 'route.ts'), 'utf8');
    const keys = [...new Set([...restore.matchAll(/\[schema\.\w+, '(\w+)'/g), ...restore.matchAll(/arr\('(\w+)'\)/g)].map((m) => m[1]))];
    const obj = exp.slice(exp.indexOf('const backup = {'));
    const missing = keys.filter((k) => !new RegExp(`\\b${k}\\b`).test(obj));
    expect(missing, 'add these to the backup object in app/api/data/export/route.ts').toEqual([]);
  });
});
