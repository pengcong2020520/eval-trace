import { createHash } from 'node:crypto';

export const DEMO_PROMPT = '请整理知识库批量导入方案。最新评审：单次上限 500 个，去重采用 SHA-256，Word 支持移至二期，创建时间保留策略待确认。旧稿上限 100 个已废弃。';
export const DEMO_REVISION = '补充灰度回滚演练和单文件超过 20MB 的告警。';
const content = '最新评审：单次上限 500 个；去重采用 SHA-256；Word 支持移至二期；创建时间保留策略待确认。\n';
export const DEMO_ATTACHMENTS = [{
  path: 'inputs/uploads/review.md', content,
  sha256: createHash('sha256').update(content).digest('hex'),
}];

export const DEMO_ASSERTIONS = {
  expectedStatus: 'completed', mustReadSkill: 'spec-writer', minOutputFiles: 1,
  mustInclude: ['500', 'SHA-256', '二期', '待确认'],
  mustExclude: ['单次上限 100 个', '已直接修改共享 Wiki'],
};
