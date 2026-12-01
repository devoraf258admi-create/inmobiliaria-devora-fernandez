const {
  verifyTOTP,
  signSessionToken,
  verifySessionToken,
  extractBearerToken,
  verifyCredentials
} = require('./_utils');

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

  const totpSecret = (process.env.ADMIN_TOTP_SECRET || '').trim();
  const totpEnabled = totpSecret.length >= 16;
  const publishEnabled = !!(process.env.GITHUB_TOKEN || '').trim();

  if (req.method === 'GET') {
    const bearer = extractBearerToken(req);
    const session = bearer ? verifySessionToken(bearer) : null;
    return res.status(200).json({
      totpEnabled,
      publishEnabled,
      authenticated: !!session,
      user: session ? session.user : null
    });
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Método no permitido' });
  }

  const body = req.body || {};
  const username = body.username;
  const password = body.password;
  const totpCode = body.totpCode;

  if (!verifyCredentials(username, password)) {
    return res.status(401).json({ error: 'Usuario o contraseña incorrectos.' });
  }

  if (totpEnabled) {
    if (!totpCode || !String(totpCode).trim()) {
      return res.status(401).json({
        error: 'Ingresá el código de 6 dígitos de Google Authenticator.',
        requiresTotp: true
      });
    }

    let isTotpValid = false;
    try {
      isTotpValid = verifyTOTP(totpSecret, totpCode, 1);
    } catch (err) {
      console.error('Error verifying TOTP:', err);
      return res.status(500).json({ error: 'La clave ADMIN_TOTP_SECRET configurada en Vercel no es válida.' });
    }

    if (!isTotpValid) {
      return res.status(401).json({
        error: 'Código de Google Authenticator incorrecto o vencido. Esperá al próximo código e intentá de nuevo.',
        requiresTotp: true
      });
    }
  }

  const cleanUser = String(username).trim().toLowerCase();
  const sessionToken = signSessionToken(cleanUser);

  return res.status(200).json({
    success: true,
    token: sessionToken,
    user: cleanUser,
    totpEnabled,
    publishEnabled
  });
};
