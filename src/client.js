// Minimal HTTP helper. Throws { status, code, message } on non-2xx.

const DEFAULT_BASE = 'https://payby.bot/api';

export async function request(baseUrl, path, { method = 'GET', body, headers = {} } = {}) {
  const url = `${(baseUrl || DEFAULT_BASE).replace(/\/$/, '')}${path}`;
  const res = await fetch(url, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    const err = new Error((data && data.error) || `http_${res.status}`);
    err.status = res.status;
    err.code = data && data.error;
    err.body = data;
    throw err;
  }
  return data;
}
