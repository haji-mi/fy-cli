import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workDir = path.join(root, '.tmp');
const packDir = path.join(workDir, 'pack');
const installDir = path.join(workDir, 'smoke-install');

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const executable = command === 'npm' && process.env.npm_execpath ? process.execPath : command;
    const commandArgs = command === 'npm' && process.env.npm_execpath ? [process.env.npm_execpath, ...args] : args;
    const child = spawn(executable, commandArgs, { cwd: root, ...options });
    let out = '';
    let err = '';
    child.stdout?.on('data', (chunk) => {
      out += String(chunk);
    });
    child.stderr?.on('data', (chunk) => {
      err += String(chunk);
    });
    child.on('error', reject);
    child.stdin?.end();
    child.on('close', (code) => {
      if (code === 0) resolve({ out, err });
      else reject(new Error(`${command} ${args.join(' ')} exited ${code}\n${out}\n${err}`));
    });
  });
}

function startMockServer() {
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      if ((req.url ?? '').endsWith('/models')) {
        res.end(JSON.stringify({ data: [{ id: 'smoke/model', owned_by: 'smoke' }] }));
        return;
      }
      res.end(
        JSON.stringify({
          model: 'smoke/model',
          choices: [{ message: { role: 'assistant', content: '你好，世界' }, finish_reason: 'stop' }],
        }),
      );
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}/v1` });
    });
  });
}

async function main() {
  if (!existsSync(path.join(root, 'dist', 'index.js'))) {
    throw new Error('dist/index.js 不存在，请先运行 npm run build');
  }

  await rm(workDir, { recursive: true, force: true });
  await mkdir(packDir, { recursive: true });
  await mkdir(installDir, { recursive: true });

  console.log('· npm pack');
  await run('npm', ['pack', '--pack-destination', packDir, '--silent']);
  const tarball = (await readdir(packDir)).find((name) => name.endsWith('.tgz'));
  if (!tarball) throw new Error('npm pack 没有生成 tarball');
  const tarballPath = path.join(packDir, tarball);
  console.log(`  ${tarball}`);

  console.log('· 安装到临时项目');
  await writeFile(path.join(installDir, 'package.json'), JSON.stringify({ name: 'smoke-install', private: true }, null, 2));
  await run('npm', ['install', tarballPath, '--no-audit', '--no-fund', '--silent'], { cwd: installDir });

  const rootPkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  const installedDir = path.join(installDir, 'node_modules', ...rootPkg.name.split('/'));
  const installedPkg = JSON.parse(await readFile(path.join(installedDir, 'package.json'), 'utf8'));
  const binRelative = installedPkg.bin?.fy;
  if (!binRelative) throw new Error('安装后的 package.json 缺少 bin.fy');
  const binPath = path.join(installedDir, binRelative);
  if (!existsSync(binPath)) throw new Error(`bin 入口不存在：${binPath}`);
  const shebang = (await readFile(binPath, 'utf8')).split('\n')[0];
  if (!shebang.startsWith('#!')) throw new Error(`bin 入口缺少 shebang：${shebang}`);

  const { server, baseUrl } = await startMockServer();
  const env = {
    ...process.env,
    NVIDIA_API_KEY: 'nvapi-smoke-test-key',
    FY_CLI_BASE_URL: baseUrl,
    FY_CLI_HOME: path.join(workDir, 'smoke-home'),
    NO_COLOR: '1',
  };

  try {
    console.log('· fy --version');
    const version = await run(process.execPath, [binPath, '--version'], { env });
    if (version.out.trim() !== installedPkg.version) {
      throw new Error(`版本不一致：${version.out.trim()} != ${installedPkg.version}`);
    }
    console.log(`  ${version.out.trim()}`);

    console.log('· fy -p（管道 stdin）');
    const child = spawn(process.execPath, [binPath, '-p', '-t', 'zh', '-m', 'smoke/model'], { env });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => {
      out += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      err += String(chunk);
    });
    child.stdin.write('Hello world\n');
    child.stdin.end();
    const code = await new Promise((resolve) => child.on('close', resolve));
    if (code !== 0) throw new Error(`fy -p 退出码 ${code}\n${err}`);
    if (out !== '你好，世界\n') throw new Error(`stdout 不干净：${JSON.stringify(out)}`);
    if (err !== '') throw new Error(`stderr 应为空：${JSON.stringify(err)}`);
    console.log('  stdout 仅包含译文，stderr 为空');

    console.log('· fy -i（文件翻译）');
    const inputPath = path.join(workDir, 'smoke-input.txt');
    const outputPath = path.join(workDir, 'smoke-output.txt');
    await writeFile(inputPath, 'Hello world\n', 'utf8');
    await run(process.execPath, [binPath, '-i', inputPath, '-o', outputPath, '-m', 'smoke/model'], { env });
    if ((await readFile(outputPath, 'utf8')) !== '你好，世界') {
      throw new Error('文件翻译输出不正确');
    }
    console.log('  文件默认另存与译文内容验证通过');

    console.log('\n冒烟测试通过');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((error) => {
  console.error(`\n冒烟测试失败：${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});