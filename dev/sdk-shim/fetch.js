let fetchMockFn = null;
export const fetchCallLog = [];

export function setFetchMock(fn) {
  fetchMockFn = fn;
}

export function resetFetchMock() {
  fetchMockFn = null;
  fetchCallLog.length = 0;
}

export async function fetch(url, init = {}) {
  fetchCallLog.push({ url: String(url), init, ts: Date.now() });
  if (fetchMockFn) {
    return await fetchMockFn(url, init);
  }
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    url: String(url),
    headers: new Headers(),
    bodyUsed: false,
    async json() { return { ok: true }; },
    async text() { return 'OK'; },
  };
}

fetch.body = {
  json: (obj) => JSON.stringify(obj),
  form: (obj) => new URLSearchParams(obj).toString(),
  text: (s) => String(s),
};

export default fetch;
