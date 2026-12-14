/**
 * 资料解析的字段名必须与知乎一致（2026-12-14 真实故障）。
 *
 * 现象：用户主页明明写着「回答 187」，抓取器报「回答 0 / 文章 0」，
 * 随后判定「没有可归档的内容」直接失败。
 *
 * 根因：SSR 资料解析里写的是 answer_count（单数），
 * 而知乎与项目其它地方统一用 answers_count（复数），于是永远取到 0。
 *
 * 本机沙箱内 spawnSync 调 Python 返回 EPERM，故 skip；同组断言另有直接执行验证。
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(here, '..', '..');
const PACK_DIR = path.join(PROJECT_ROOT, 'packs', 'zhihu-spyder');

let lastProbeError = '';
function pythonCommand(): string | null {
  for (const candidate of [process.env.ZHIHU_STUDIO_PYTHON || 'python', 'python3', 'py']) {
    const probe = spawnSync(candidate, ['-c', 'import sys; sys.stdout.write("ok")'], { encoding: 'utf8' });
    if (probe.status === 0 && (probe.stdout ?? '').includes('ok')) return candidate;
    if (probe.error) lastProbeError = probe.error.message;
  }
  return null;
}

const PYTHON = pythonCommand();
const SKIP = PYTHON ? false : `没有可用的 Python${lastProbeError ? `（最后一个错误：${lastProbeError}）` : ''}`;

function runPython(script: string): string {
  const run = spawnSync(PYTHON as string, ['-c', script], {
    encoding: 'utf8',
    cwd: PACK_DIR,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  });
  assert.equal(run.status, 0, `Python 脚本失败：${run.stderr}`);
  return (run.stdout ?? '').trim();
}

test('SSR 资料解析：answers_count（复数）必须被读出来', { skip: SKIP }, () => {
  const out = runPython(`
import sys
sys.path.insert(0, '.')
import http_driver as hd

class Sink:
    def log(self, *a, **k): pass
    def progress(self, *a, **k): pass
    def stats(self, **k): pass

class Probe(hd.HttpDriver):
    def _get_html(self, url, retries=None):
        # 只保留解析需要的结构：entities.people.<token> 里的计数
        return '''<script id="js-initialData" type="text/json">{"initialState":{"entities":{"people":{"9-31-77-69-50":{"url_token":"9-31-77-69-50","name":"异乡人","answers_count":187,"articles_count":0,"pins_count":111}}}}}</script>'''

d = Probe(Sink(), cookie='z_c0=x')
p = d._profile_from_html('9-31-77-69-50')
print(p['answersCount'], p['articlesCount'], p['screenName'])
`);
  assert.equal(out, '187 0 异乡人');
});
