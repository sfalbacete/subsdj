// SubSDJ · publishes the synth to its public repo (remote `subsdj`, GitHub Pages serves its main).
// What goes out is the folder as it is in the last commit (HEAD), minus PRIVATE (docs/: design notes
// and plans stay in the private repo). One commit per publish, titled «SubSDJ», on top of the public
// main — no history of the private repo, no tags, no changelog.
// Usage (from anywhere in the private repo, with the work committed):
//   node tools/publish.mjs            → adds one commit on top of the public main
//   node tools/publish.mjs --fresh    → REPLACES the public history with that single commit (force push)
//   node tools/publish.mjs --dry      → builds the commit and says what it would do, pushes nothing
//   node tools/publish.mjs --rev=SHA  → publishes that commit instead of HEAD (the pre-push hook passes the one being pushed)
// The private repo's .git/hooks/pre-push runs it on every push of master to origin: commit + push = published.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';

const PREFIX = 'WebAudioAPI/synth_test', REMOTE = 'subsdj', PRIVATE = ['docs'];
const args = new Set(process.argv.slice(2)), fresh = args.has('--fresh'), dry = args.has('--dry');
const rev = (process.argv.find(a => a.startsWith('--rev=')) || '--rev=HEAD').slice(6);
const git = (a, env) => execFileSync('git', a, { encoding: 'utf8', env: env ? { ...process.env, ...env } : process.env }).trim();

process.chdir(git(['rev-parse', '--show-toplevel']));
const dirty = rev === 'HEAD' && git(['status', '--porcelain', '--', PREFIX]);
if (dirty) console.log('note: uncommitted changes in ' + PREFIX + ' are NOT published (only HEAD is)');

// the public tree: HEAD's folder, without the private paths (a throwaway index, the real one is not touched)
const idx = path.join(os.tmpdir(), 'subsdj-publish-' + Date.now() + '.idx'), env = { GIT_INDEX_FILE: idx };
let tree;
try {
  git(['read-tree', git(['rev-parse', rev + ':' + PREFIX])], env);
  for (const p of PRIVATE) git(['rm', '-r', '--cached', '-q', '--ignore-unmatch', '--', p], env);
  tree = git(['write-tree'], env);
} finally { try { fs.unlinkSync(idx); } catch {} }

git(['fetch', '-q', REMOTE, 'main']);
const pub = git(['rev-parse', 'FETCH_HEAD']);
if (!fresh && git(['rev-parse', pub + '^{tree}']) === tree) { console.log('nothing to publish: the public main already has this tree'); process.exit(0); }
const commit = git(['commit-tree', tree, ...(fresh ? [] : ['-p', pub]), '-m', 'SubSDJ']);
console.log((fresh ? 'fresh' : 'on top of ' + pub.slice(0, 7)) + ' → ' + commit.slice(0, 7) + ' (tree ' + tree.slice(0, 7) + ', without ' + PRIVATE.join(', ') + ')');
if (dry) { console.log('dry run: nothing pushed'); process.exit(0); }
git(['push', ...(fresh ? ['--force'] : []), REMOTE, commit + ':refs/heads/main']);
console.log('pushed to ' + REMOTE + '/main');
