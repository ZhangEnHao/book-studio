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

test('SSR 资料解析：真实页面里计数只在标签栏，资料实体在 entities.users', { skip: SKIP }, () => {
  const out = runPython(`
import sys
sys.path.insert(0, '.')
import http_driver as hd

class Sink:
    def log(self, *a, **k): pass
    def progress(self, *a, **k): pass
    def stats(self, **k): pass

class Probe(hd.HttpDriver):
    def _get_html(self, url, retries=None, kind=""):
        # 真实主页结构（2026-12-14 实测，去掉无关脚本）：
        # 1) 资料在 entities.users.<token>，字段是 camelCase，且**没有任何计数**；
        # 2) 「回答 188 / 文章 0 / 想法 111」只出现在标签栏（与 og:description 的回答数）。
        return '''<html><head>
<meta property="og:description" content="电商十年防身行业老板 Gks397 回答数 188，获得 12,151 次赞同"/>
</head><body>
<a class="Tabs-link" href="/people/9-31-77-69-50/answers">回答<span class="Tabs-meta">188</span></a>
<a class="Tabs-link" href="/people/9-31-77-69-50/posts">文章<span class="Tabs-meta">0</span></a>
<a class="Tabs-link" href="/people/9-31-77-69-50/pins">想法<span class="Tabs-meta">111</span></a>
<script id="js-initialData" type="text/json">{"initialState":{"entities":{"people":{},"users":{"9-31-77-69-50":{"urlToken":"9-31-77-69-50","name":"异乡人","headline":"电商十年防身行业老板 Gks397"}}}}}</script>
</body></html>'''

d = Probe(Sink(), cookie='z_c0=x')
p = d._profile_from_html('9-31-77-69-50')
print(p['answersCount'], p['articlesCount'], p['pinsCount'], p['screenName'], p['token'])
`);
  assert.equal(out, '188 0 111 异乡人 9-31-77-69-50');
});
