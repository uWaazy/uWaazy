import { copyFileSync, mkdirSync } from 'node:fs';

const output = 'assets/bergamot';
mkdirSync(output + '/worker', { recursive: true });
for (const file of ['translator.js', 'worker/translator-worker.js', 'worker/bergamot-translator-worker.js', 'worker/bergamot-translator-worker.wasm']) {
  copyFileSync('node_modules/@browsermt/bergamot-translator/' + file, output + '/' + file);
}
