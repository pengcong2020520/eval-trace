/** 真正通过 HTTP 采集分页数据；原始响应及校验后的游标一起入账。 */
export async function collectPlatforms({ baseUrl, ledger, now, replay = false, fetchImpl = globalThis.fetch }) {
  const url = new URL(baseUrl);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password || url.pathname !== '/') throw new Error('模拟采集仅允许本机平台地址。');
  const platforms = ['douyin', 'xiaohongshu', 'bilibili'];
  const results = await Promise.all(platforms.map(async platform => {
    let cursor = replay ? '' : ledger.cursor(platform), pages = 0, added = 0, seen = new Set();
    while (cursor !== 'end') {
      if (seen.has(cursor) || pages >= 100) throw new Error('模拟平台分页循环，停止采集。');
      seen.add(cursor);
      const response = await fetchImpl(`${baseUrl}/platforms/${platform}/posts?cursor=${encodeURIComponent(cursor)}`, { redirect: 'error', signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw new Error('模拟平台返回失败，游标保持原值。');
      const raw = await response.text(); if (Buffer.byteLength(raw) > 1024 * 1024) throw new Error('模拟平台数据超过采集上限。');
      const page = JSON.parse(raw);
      if (page.platform !== platform || page.source !== 'simulated-platform-http' || !Array.isArray(page.items) || ![null, 'string'].includes(page.next_cursor === null ? null : typeof page.next_cursor)) throw new Error('模拟平台分页契约无效。');
      added += ledger.ingest(platform, cursor, page, now); pages++;
      cursor = page.next_cursor ?? 'end';
    }
    return { platform, pages, newLeads: added };
  }));
  return results;
}
