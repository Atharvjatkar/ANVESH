import { spawn } from 'node:child_process';

const serverProc = spawn(process.execPath, ['server/index.mjs'], {
  stdio: 'inherit',
  env: { ...process.env, PORT: process.env.PORT || '4173' },
});

const viteBin = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const viteProc = spawn(viteBin, ['vite'], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
});

function shutdown() {
  serverProc.kill();
  viteProc.kill();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
serverProc.on('exit', (code) => {
  if (code) viteProc.kill();
});
viteProc.on('exit', (code) => {
  serverProc.kill();
  process.exit(code || 0);
});
