import { copyFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const src = resolve('dist', 'index.html');
const dest = resolve('dist', 'FlowCharticus.html');

if (!existsSync(src)) {
  console.error('Expected dist/index.html to exist after vite build.');
  process.exit(1);
}

copyFileSync(src, dest);
console.log('Standalone single-file build written to dist/FlowCharticus.html');
