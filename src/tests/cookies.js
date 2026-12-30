// Cookies of one test, so that a login carries over to the next call. Kept in
// memory and gone when the test ends.
export class CookieJar {
  constructor(cookies = []) { this.cookies = cookies; }
  copy() { return new CookieJar([...this.cookies]); }
  // Those of another jar as well; where both have one, the other's counts.
  with(other) { const same = (a, b) => a.name === b.name && a.host === b.host && a.path === b.path; return new CookieJar([...this.cookies.filter((mine) => !other.cookies.some((theirs) => same(mine, theirs))), ...other.cookies]); }

  // What changed in a copy since `before`: cookies that are new, and those that are gone.
  learn(before, copy) {
    const same = (a, b) => a.name === b.name && a.host === b.host && a.path === b.path;
    const fresh = copy.cookies.filter((item) => !before.cookies.includes(item));
    const gone = before.cookies.filter((item) => !copy.cookies.some((other) => same(item, other)));
    this.cookies = [...this.cookies.filter((mine) => ![...fresh, ...gone].some((other) => same(mine, other))), ...fresh];
  }

  store(url, headers) {
    const { hostname, pathname } = new URL(url);
    for (const line of [].concat(headers || [])) {
      const [pair, ...attributes] = String(line).split(';');
      const at = pair.indexOf('=');
      if (at < 1) continue;
      const cookie = { name: pair.slice(0, at).trim(), value: pair.slice(at + 1).trim(), host: hostname, exact: true, path: pathname.replace(/\/[^/]*$/, '') || '/', expires: Infinity, secure: false };
      for (const attribute of attributes) {
        const [key, value = ''] = attribute.split('=').map((part) => part.trim());
        if (/^domain$/i.test(key) && value) {
          const domain = value.replace(/^\./, '').toLowerCase();
          if (hostname !== domain && !hostname.endsWith(`.${domain}`)) { cookie.name = ''; break; } // not theirs to set
          Object.assign(cookie, { host: domain, exact: false });
        } else if (/^path$/i.test(key) && value.startsWith('/')) cookie.path = value;
        else if (/^max-age$/i.test(key)) cookie.expires = Date.now() + Number(value) * 1000;
        else if (/^expires$/i.test(key) && cookie.expires === Infinity) { const at = Date.parse(value); if (!Number.isNaN(at)) cookie.expires = at; }
        else if (/^secure$/i.test(key)) cookie.secure = true;
      }
      if (!cookie.name) continue;
      this.cookies = this.cookies.filter((old) => !(old.name === cookie.name && old.host === cookie.host && old.path === cookie.path));
      if (cookie.expires > Date.now()) this.cookies.push(cookie);
    }
  }

  header(url) {
    const { hostname, pathname, protocol } = new URL(url);
    const local = hostname === 'localhost' || hostname === '127.0.0.1';
    return this.cookies.filter((cookie) => cookie.expires > Date.now()
      && (hostname === cookie.host || (!cookie.exact && hostname.endsWith(`.${cookie.host}`)))
      && (pathname === cookie.path || pathname.startsWith(cookie.path.endsWith('/') ? cookie.path : `${cookie.path}/`))
      && (!cookie.secure || protocol === 'https:' || local)).map((cookie) => `${cookie.name}=${cookie.value}`).join('; ');
  }
}
