import test from 'node:test';
import assert from 'node:assert/strict';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { Auth0AuthenticationError, Auth0Authenticator } from '../src/auth0.js';

async function fixture() {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const publicJwk = await exportJWK(publicKey);
  publicJwk.kid = 'test-key';
  publicJwk.use = 'sig';
  publicJwk.alg = 'RS256';
  const issuer = 'https://esvane-test.us.auth0.com/';
  const audience = 'https://api.esvane.test';
  const jwks = createLocalJWKSet({ keys: [publicJwk] });
  const sign = async (overrides = {}) => {
    const now = Math.floor(Date.now() / 1000);
    let jwt = new SignJWT({ permissions: ['profile:read'], ...overrides.payload })
      .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
      .setIssuer(overrides.issuer || issuer)
      .setAudience(overrides.audience || audience)
      .setSubject(overrides.subject === undefined ? 'auth0|user-123' : overrides.subject)
      .setIssuedAt(now)
      .setExpirationTime(overrides.exp || now + 300);
    return jwt.sign(privateKey);
  };
  return { issuer, audience, jwks, sign };
}

test('Auth0 validator accepts an RS256 access token only for the configured issuer and audience', async () => {
  const { issuer, audience, jwks, sign } = await fixture();
  const auth = new Auth0Authenticator({ issuerBaseUrl: issuer, audience, jwks });
  const token = await sign();
  const identity = await auth.authenticateAuthorizationHeader('Bearer ' + token);
  assert.equal(identity.provider, 'auth0');
  assert.equal(identity.providerSubject, 'auth0|user-123');
  assert.deepEqual(identity.permissions, ['profile:read']);
  assert.equal(identity.algorithm, 'RS256');
});

test('Auth0 validator rejects wrong audience, wrong issuer and malformed bearer input', async () => {
  const { issuer, audience, jwks, sign } = await fixture();
  const auth = new Auth0Authenticator({ issuerBaseUrl: issuer, audience, jwks });
  await assert.rejects(() => auth.authenticateAuthorizationHeader(''), (error) =>
    error instanceof Auth0AuthenticationError && error.code === 'AUTH0_BEARER_REQUIRED');
  const wrongAudience = await sign({ audience: 'https://wrong.example' });
  await assert.rejects(() => auth.authenticateAuthorizationHeader('Bearer ' + wrongAudience), (error) =>
    error instanceof Auth0AuthenticationError && error.code === 'AUTH0_TOKEN_INVALID');
  const wrongIssuer = await sign({ issuer: 'https://wrong.auth0.com/' });
  await assert.rejects(() => auth.authenticateAuthorizationHeader('Bearer ' + wrongIssuer), (error) =>
    error instanceof Auth0AuthenticationError && error.code === 'AUTH0_TOKEN_INVALID');
});

test('Auth0 validator requires a subject claim', async () => {
  const { issuer, audience, jwks, sign } = await fixture();
  const auth = new Auth0Authenticator({ issuerBaseUrl: issuer, audience, jwks });
  const token = await sign({ subject: '' });
  await assert.rejects(() => auth.authenticateAuthorizationHeader('Bearer ' + token), (error) =>
    error instanceof Auth0AuthenticationError && error.code === 'AUTH0_SUBJECT_REQUIRED');
});
