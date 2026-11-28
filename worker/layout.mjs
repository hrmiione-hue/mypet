import confirmedIds from './confirmed-ids.json' with { type: 'json' };

const siteOrigin = 'https://hrmiione-hue.github.io';
const githubUrl = 'https://api.github.com/repos/hrmiione-hue/mypet/contents/layout.json';
const ids = new Set(confirmedIds);
const encoder = new TextEncoder();

function reply(status, body = null) {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': siteOrigin,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Cache-Control': 'no-store',
      Vary: 'Origin',
    },
  });
}

function validItems(items) {
  return Array.isArray(items) && items.length === ids.size &&
    new Set(items.map(item => item?.id)).size === ids.size &&
    items.every(item => ids.has(item?.id) && Number.isInteger(item.row) && item.row >= 1 && item.row <= 5);
}

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname !== '/layout') return reply(404);
    if (request.headers.get('Origin') !== siteOrigin) return reply(403);
    if (request.method === 'OPTIONS') return reply(204);
    if (request.method !== 'POST') return reply(405);
    if (!env.GITHUB_LAYOUT_TOKEN || !/^[0-9a-f]{64}$/.test(env.LAYOUT_ADMIN_KEY || '')) {
      return reply(503, { error: 'setup' });
    }

    const authorization = request.headers.get('Authorization') || '';
    if (!/^Bearer [0-9a-f]{64}$/.test(authorization) || !crypto.subtle.timingSafeEqual(
      encoder.encode(authorization.slice(7)), encoder.encode(env.LAYOUT_ADMIN_KEY),
    )) return reply(401, { error: 'auth' });

    if (!request.headers.get('Content-Type')?.startsWith('application/json')) return reply(415);
    const reader = request.body?.getReader();
    if (!reader) return reply(400);
    const decoder = new TextDecoder();
    let text = '';
    let size = 0;
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      size += chunk.value.byteLength;
      if (size > 4096) {
        await reader.cancel();
        return reply(413);
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    let data;
    try {
      data = JSON.parse(text + decoder.decode());
    } catch {
      return reply(400, { error: 'invalid' });
    }
    if (!validItems(data?.items) ||
        !(data.revision === null || /^[0-9a-f-]{36}$/.test(data.revision))) {
      return reply(400, { error: 'invalid' });
    }

    const headers = {
      Authorization: `Bearer ${env.GITHUB_LAYOUT_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
      'User-Agent': 'mypet-layout-worker',
    };
    try {
      const current = await fetch(`${githubUrl}?ref=main`, { headers });
      if (!current.ok) return reply(502, { error: 'github' });
      const file = await current.json();
      const saved = JSON.parse(atob(file.content));
      if (saved.revision !== data.revision) return reply(409, { error: 'conflict' });

      const items = data.items.map(({ id, row }) => ({ id, row }));
      if (JSON.stringify(saved.items) === JSON.stringify(items)) {
        return reply(200, { revision: saved.revision });
      }
      const revision = crypto.randomUUID();
      const update = await fetch(githubUrl, {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          branch: 'main',
          message: 'Save shared closet layout',
          content: btoa(JSON.stringify({ revision, items }, null, 2) + '\n'),
          sha: file.sha,
        }),
      });
      if (update.status === 409) return reply(409, { error: 'conflict' });
      if (!update.ok) return reply(502, { error: 'github' });
      return reply(200, { revision });
    } catch {
      return reply(502, { error: 'github' });
    }
  },
};
