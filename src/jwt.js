// Tiny ES/EdDSA JWT sign+verify, no dependencies. Supports ES256/384/512, EdDSA.
// Signatures are JWS-standard raw r||s (IEEE P1363) for ECDSA.

import crypto from 'node:crypto';

const SPEC = {
  ES256: { kind: 'ec', hash: 'sha256' },
  ES384: { kind: 'ec', hash: 'sha384' },
  ES512: { kind: 'ec', hash: 'sha512' },
  EdDSA: { kind: 'ed25519' },
};

function b64url(buf) { return Buffer.from(buf).toString('base64url'); }
function b64urlDecode(s) { return Buffer.from(s, 'base64url'); }

// `privateKey` may be a PEM string or base64(PKCS8 DER).
function toPrivateKey(priv) {
  if (priv.includes('BEGIN')) return crypto.createPrivateKey(priv);
  const pem = `-----BEGIN PRIVATE KEY-----\n${priv.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`;
  return crypto.createPrivateKey(pem);
}
function toPublicKey(pub) {
  if (pub.includes('BEGIN')) return crypto.createPublicKey(pub);
  const pem = `-----BEGIN PUBLIC KEY-----\n${pub.match(/.{1,64}/g).join('\n')}\n-----END PUBLIC KEY-----\n`;
  return crypto.createPublicKey(pem);
}

export function signJwt(claims, { privateKey, alg = 'ES384', kid } = {}) {
  const spec = SPEC[alg];
  if (!spec) throw new Error(`unsupported_alg: ${alg}`);
  const header = { alg, typ: 'JWT', ...(kid ? { kid } : {}) };
  const h = b64url(JSON.stringify(header));
  const p = b64url(JSON.stringify(claims));
  const signingInput = Buffer.from(`${h}.${p}`, 'utf8');
  const key = toPrivateKey(privateKey);
  const sig = spec.kind === 'ed25519'
    ? crypto.sign(null, signingInput, key)
    : crypto.sign(spec.hash, signingInput, { key, dsaEncoding: 'ieee-p1363' });
  return `${h}.${p}.${b64url(sig)}`;
}

export function decodeJwt(token) {
  const [h, p, s] = String(token).split('.');
  if (!h || !p || !s) throw new Error('invalid_jwt_format');
  return {
    header: JSON.parse(b64urlDecode(h).toString('utf8')),
    claims: JSON.parse(b64urlDecode(p).toString('utf8')),
    signature: s,
  };
}

export function verifyJwt(token, { publicKey, expectedAlg, clockSkewSec = 30 } = {}) {
  const [h, p, s] = String(token).split('.');
  if (!h || !p || !s) throw new Error('invalid_jwt_format');
  const header = JSON.parse(b64urlDecode(h).toString('utf8'));
  const spec = SPEC[header.alg];
  if (!spec) throw new Error('unsupported_alg');
  if (expectedAlg && header.alg !== expectedAlg) throw new Error('alg_mismatch');

  const signingInput = Buffer.from(`${h}.${p}`, 'utf8');
  const sig = b64urlDecode(s);
  const key = toPublicKey(publicKey);
  const ok = spec.kind === 'ed25519'
    ? crypto.verify(null, signingInput, key, sig)
    : crypto.verify(spec.hash, signingInput, { key, dsaEncoding: 'ieee-p1363' }, sig);
  if (!ok) throw new Error('invalid_signature');

  const claims = JSON.parse(b64urlDecode(p).toString('utf8'));
  const now = Math.floor(Date.now() / 1000);
  if (typeof claims.exp === 'number' && claims.exp + clockSkewSec < now) throw new Error('expired');
  if (typeof claims.nbf === 'number' && claims.nbf - clockSkewSec > now) throw new Error('not_yet_valid');
  return { header, claims };
}
