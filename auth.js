const { Issuer } = require('openid-client');
const crypto = require('crypto');

let client = null;

async function initAuth() {
  const issuer = await Issuer.discover(process.env.AUTHENTIK_ISSUER);
  client = new issuer.Client({
    client_id:     process.env.CLIENT_ID,
    client_secret: process.env.CLIENT_SECRET,
    redirect_uris: [process.env.REDIRECT_URI],
    response_types: ['code'],
  });
  console.log('OIDC provider discovered:', issuer.issuer);
}

// Express middleware: attaches req.user from session, or null
function authMiddleware() {
  return (req, res, next) => {
    if (req.session && req.session.user) {
      req.user = req.session.user;
    } else {
      req.user = null;
    }
    next();
  };
}

// GET /auth/login — start the OIDC flow
async function loginHandler(req, res) {
  if (!client) return res.status(503).send('OIDC not initialised');
  const state = crypto.randomBytes(16).toString('hex');
  req.session.oauthState = state;
  const url = client.authorizationUrl({
    scope: 'openid profile email',
    state,
  });
  res.redirect(url);
}

// GET /auth/callback — exchange code for tokens, create session
async function callbackHandler(req, res) {
  if (!client) return res.status(503).send('OIDC not initialised');
  try {
    const params = client.callbackParams(req);
    const tokenSet = await client.callback(process.env.REDIRECT_URI, params, {
      state: req.session.oauthState,
    });
    const claims = tokenSet.claims();
    req.session.user = {
      id: claims.sub,
      displayName: claims.preferred_username || claims.name || claims.sub,
    };
    // Clean up
    delete req.session.oauthState;
    res.redirect('/');
  } catch (err) {
    console.error('OIDC callback error:', err.message);
    res.status(500).send('Authentication failed: ' + err.message);
  }
}

// GET /auth/logout — destroy session
function logoutHandler(req, res) {
  req.session.destroy(() => {
    res.redirect('/');
  });
}

// GET /auth/me — return current user (for client polling)
function meHandler(req, res) {
  res.json((req.session && req.session.user) || null);
}

module.exports = { initAuth, authMiddleware, loginHandler, callbackHandler, logoutHandler, meHandler };
