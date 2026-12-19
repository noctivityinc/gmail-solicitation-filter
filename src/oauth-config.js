// Explicit public origin/path: never infer these values from proxy headers.
export function oauthConfig(config) {
 if (config.oauth === undefined) return {mode:'desktop'};
 const o = config.oauth;
 if (!o || typeof o !== 'object' || Array.isArray(o)) throw Error('Invalid OAuth configuration');
 if (o.mode === 'desktop' && Object.keys(o).length === 1) return o;
 if (o.mode !== 'web' || Object.keys(o).sort().join(',') !== 'listenPort,mode,redirectUri' ||
     !Number.isInteger(o.listenPort) || o.listenPort < 1024 || o.listenPort > 65535 || typeof o.redirectUri !== 'string') {
  throw Error('Invalid OAuth configuration');
 }
 let u;
 try { u = new URL(o.redirectUri); } catch { throw Error('Invalid OAuth HTTPS redirect URI'); }
 // A canonical, non-root, dedicated prefix with conservative unencoded path segments.
 if (u.protocol !== 'https:' || u.username || u.password || /[?#]/.test(o.redirectUri) ||
     u.href !== o.redirectUri || !/^\/(?:[A-Za-z0-9_-]+\/)+callback$/.test(u.pathname) ||
     !u.hostname.includes('.') || u.hostname.endsWith('.') || u.hostname === '127.0.0.1') {
  throw Error('Invalid OAuth HTTPS redirect URI; use a dedicated /prefix/callback path');
 }
 return o;
}
