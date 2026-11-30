// The Flutter plugin is used as a git dependency, without a build, so the files that scripts/assemble-platforms.js
// generates for it are committed. Run after `npm run build`: the fresh assembly must equal the committed copy.
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const generated = ['platforms/flutter/ios/Classes/native', 'platforms/flutter/release-assets.json', 'platforms/flutter/LICENSE'];
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);
// Changed or deleted tracked files, then new files, ignored ones included.
const stale = [...git('diff', '--name-only', '--', ...generated), ...git('ls-files', '--others', '--', ...generated)];
if (stale.length) {
  console.error('Flutter generated files differ from a fresh assembly. Commit the output of `npm run build`:');
  for (const file of stale) console.error(`  ${file}`);
  process.exit(1);
}
console.log('Flutter generated files match the committed copy.');
