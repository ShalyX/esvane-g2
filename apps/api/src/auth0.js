import { createRemoteJWKSet, jwtVerify } from 'jose';

export class Auth0AuthenticationError extends Error {
  constructor(code = 'AUTH0_TOKEN_INVALID', status = 401) {
    super(code);
    this.name = 'Auth0AuthenticationError';
    this.code = code;
    this.status = status;
  }
}

function normalizeIssuer(issuerBaseUrl) {
  let parsed;
  try { parsed = new URL(issuerBaseUrl); } catch { throw new TypeError('AUTH0_ISSUER_INVALID'); }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new TypeError('AUTH0_ISSUER_INVALID');
  }
  parsed.pathname = parsed.pathname.replace(/\/+$/, '') + '/';
  return parsed.toString();
}

export class Auth0Authenticator {
  constructor({ issuerBaseUrl, audience, jwks = null, clockTolerance = 5 }) {
    if (typeof audience !== 'string' || !audience || audience.length > 512) throw new TypeError('AUTH0_AUDIENCE_INVALID');
    this.issuer = normalizeIssuer(issuerBaseUrl);
    this.audience = audience;
    this.jwks = jwks || createRemoteJWKSet(new URL('.well-known/jwks.json', this.issuer));
    this.clockTolerance = clockTolerance;
  }

  async authenticateAuthorizationHeader(header) {
    if (typeof header !== 'string' || !header.startsWith('Bearer ') || header.length < 32) {
      throw new Auth0AuthenticationError('AUTH0_BEARER_REQUIRED');
    }
    const token = header.slice(7).trim();
    if (!token || /\s/.test(token)) throw new Auth0AuthenticationError('AUTH0_BEARER_REQUIRED');
    try {
      const { payload, protectedHeader } = await jwtVerify(token, this.jwks, {
        issuer: this.issuer,
        audience: this.audience,
        algorithms: ['RS256'],
        clockTolerance: this.clockTolerance,
      });
      if (typeof payload.sub !== 'string' || !payload.sub || payload.sub.length > 512) {
        throw new Auth0AuthenticationError('AUTH0_SUBJECT_REQUIRED');
      }
      return {
        provider: 'auth0',
        providerSubject: payload.sub,
        permissions: Array.isArray(payload.permissions) ? payload.permissions.filter((value) => typeof value === 'string') : [],
        tokenId: typeof payload.jti === 'string' ? payload.jti : null,
        expiresAt: typeof payload.exp === 'number' ? new Date(payload.exp * 1000).toISOString() : null,
        algorithm: protectedHeader.alg,
      };
    } catch (error) {
      if (error instanceof Auth0AuthenticationError) throw error;
      throw new Auth0AuthenticationError('AUTH0_TOKEN_INVALID');
    }
  }
}
