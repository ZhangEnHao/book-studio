import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

import { prepareEpubImages, dedupeEpubImages } from '../host/book/epub-images.js';
import type { EpubImage } from '../host/book/epub.js';
import type { ScopedLogger } from '../host/logbus.js';
import type { WorkspaceStore } from '../host/workspace/store.js';

const PYTHON = process.env.PYTHON_PATH || 'python';
const pillowOk = spawnSync(PYTHON, ['-c', 'import PIL'], { stdio: 'ignore' }).status === 0;

test('按字节去重：同一张图只进 EPUB 一次', () => {
  const bytes = Buffer.from([1, 2, 3, 4]);
  const images: EpubImage[] = [
    { file: 'a.jpg', bytes, mediaType: 'image/jpeg' },
    { file: 'b.jpg', bytes: Buffer.from(bytes), mediaType: 'image/jpeg' },
    { file: 'c.png', bytes: Buffer.from([5, 6, 7]), mediaType: 'image/png' },
  ];
  const result = dedupeEpubImages(images);
  assert.equal(result.images.length, 2);
  assert.equal(result.fileMap.get('b.jpg'), 'a.jpg');
  assert.equal(result.dedupedBytes, 4);
});

test(
  'Pillow 压缩：PNG 换 JPEG、动图换 WebP、重复字节只留一份',
  { skip: !pillowOk },
  async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zhihu-epub-image-opt-'));
    const assets = path.join(root, 'assets');
    const storeDir = path.join(root, 'store');
    fs.mkdirSync(assets, { recursive: true });
    fs.mkdirSync(storeDir, { recursive: true });

    const generator = path.join(root, 'generate.py');
    fs.writeFileSync(
      generator,
      [
        'from PIL import Image, ImageDraw',
        'import random',
        'rng = random.Random(7)',
        'im = Image.new("RGB", (900, 600))',
        'im.putdata([(rng.randrange(256), rng.randrange(256), rng.randrange(256)) for _ in range(900 * 600)])',
        'im.save(r"' + path.join(assets, 'a.png').replace(/\\/g, '\\\\') + '", optimize=True)',
        'frames = []',
        'rng2 = random.Random(11)',
        'for i in range(12):',
        '    frame = Image.new("RGB", (400, 300))',
        '    frame.putdata([(rng2.randrange(256), rng2.randrange(256), rng2.randrange(256)) for _ in range(400 * 300)])',
        '    d = ImageDraw.Draw(frame)',
        '    d.ellipse((i * 20, 60, i * 20 + 80, 140), fill=(230, 180, 60))',
        '    frames.append(frame)',
        'frames[0].save(r"' + path.join(assets, 'anim.gif').replace(/\\/g, '\\\\') + '",',
        '               save_all=True, append_images=frames[1:], duration=100, loop=0)',
      ].join('\n'),
      'utf8',
    );
    assert.equal(spawnSync(PYTHON, [generator], { stdio: 'ignore' }).status, 0, '生成测试图片失败');
    fs.copyFileSync(path.join(assets, 'a.png'), path.join(assets, 'copy.png'));

    const originals = new Map<string, EpubImage>();
    for (const file of ['a.png', 'copy.png', 'anim.gif']) {
      originals.set(file, {
        file,
        bytes: fs.readFileSync(path.join(assets, file)),
        mediaType: file.endsWith('.gif') ? 'image/gif' : 'image/png',
      });
    }
    const store = {
      storeDir,
      assetPath: (file: string) => path.join(assets, file),
    } as unknown as WorkspaceStore;
    const logger = {
      info: () => undefined,
      warn: () => undefined,
      debug: () => undefined,
      error: () => undefined,
    } as unknown as ScopedLogger;

    let plan!: Awaited<ReturnType<typeof prepareEpubImages>>;
    try {
      plan = await prepareEpubImages({ images: [...originals.values()], store, pythonPath: PYTHON, logger });
      assert.equal(plan.stats.usedOptimizer, true, 'Pillow 可用时应走压缩');
      assert.equal(plan.images.length, 2, '重复图片应只留一份');
      assert.equal(plan.fileMap.get('copy.png'), plan.fileMap.get('a.png'));

      const png = plan.images.find((image) => image.mediaType === 'image/jpeg');
      assert.ok(png, 'PNG 应转成 JPEG');
      assert.ok(png.file.endsWith('.jpg'), `实际文件名：${png.file}`);
      assert.ok(fs.statSync(png.path!).size < originals.get('a.png')!.bytes!.byteLength, 'JPEG 应更小');

      const anim = plan.images.find((image) => image.mediaType === 'image/webp');
      assert.ok(anim, '动图应转成 WebP');
      assert.ok(anim.file.endsWith('.webp'), `实际文件名：${anim.file}`);
      assert.ok(fs.statSync(anim.path!).size < originals.get('anim.gif')!.bytes!.byteLength, 'WebP 动图应更小');
    } finally {
      await plan?.cleanup();
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);
