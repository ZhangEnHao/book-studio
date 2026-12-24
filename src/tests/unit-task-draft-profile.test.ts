import assert from 'node:assert/strict';
import test from 'node:test';

import type { AuthorProfile } from '../shared/contracts.js';
import { TaskDraft } from '../web/views/tasks/draft.js';

function profile(screenName: string, token: string): AuthorProfile {
  return {
    token,
    screenName,
    profileUrl: `https://xueqiu.com/u/${token}`,
    answersCount: 0,
    articlesCount: 0,
    pinsCount: 0,
  };
}

test('任务草稿：重新识别后，上一次自动填的署名与书名跟着正确作者更新', () => {
  const draft = TaskDraft.createNew([], '');
  draft.setContentType('posts');
  draft.applyProfile(profile('停手豪', '4494864719'));
  assert.equal(draft.config.authorName, '停手豪');
  assert.equal(draft.config.name, '停手豪的文集');

  draft.applyProfile(profile('自在谷', '1720252828'));
  assert.equal(draft.config.authorName, '自在谷');
  assert.equal(draft.config.name, '自在谷的文集');
  assert.equal(draft.profile?.token, '1720252828');
});

test('任务草稿：用户手改过的署名与书名，重新识别不覆盖', () => {
  const draft = TaskDraft.createNew([], '');
  draft.setContentType('column');
  draft.applyProfile(profile('停手豪', '4494864719'));
  draft.setName('我的自选书名');
  draft.patch({ authorName: '谷子' });

  draft.applyProfile(profile('自在谷', '1720252828'));
  assert.equal(draft.config.authorName, '谷子');
  assert.equal(draft.config.name, '我的自选书名');
});
