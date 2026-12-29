import { cp, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixture as parentFixture, until } from '../../whalelife-plugin-qq/tests/fixture.ts';

export { until };
/** Pin optional dependencies when another development checkout is being rebuilt. */
export function dependencyPackage(id: 'gallery' | 'vision') {
  return resolve(process.env[`QZONE_TEST_${id.toUpperCase()}`] ?? fileURLToPath(new URL(`../../whalelife-plugin-${id}/dist/${id}`, import.meta.url)));
}
/** Select a separately built candidate without replacing the previous dist package. */
export async function fixture(t: Parameters<typeof parentFixture>[0], options: Parameters<typeof parentFixture>[1] = {}) {
  const candidate = process.env.QZONE_TEST_PACKAGE;
  const parent = options.packagePath ?? (options.hostBoot ? process.env.QZONE_TEST_LEGACY_QQ : process.env.QZONE_TEST_QQ);
  return parentFixture(t, { ...options, ...(parent ? { packagePath: resolve(parent) } : {}), preparePlugin: async root => {
    if (options.hostBoot && parent && parent === process.env.QZONE_TEST_LEGACY_QQ) {
      // Historical QQ binds an explicit persona; current QQ follows the active one.
      const path = join(root, 'data/config.json'), raw = JSON.parse(await readFile(path, 'utf8'));
      if (!raw.personaId) { raw.personaId = 'a'; await writeFile(path, JSON.stringify(raw)); }
    }
    if (candidate) await cp(resolve(candidate), join(root, 'sub/qzone'), { recursive: true });
    await options.preparePlugin?.(root);
  } });
}
