const { verifySessionToken, extractBearerToken } = require('./_utils');

const OWNER = 'devoraf258admi-create';
const REPO = 'inmobiliaria-devora-fernandez';
const BRANCH = 'main';

const ALLOWED_TEXT_FILES = new Set([
  'data/properties.json',
  'data/site-content.json'
]);

function isAllowedUploadPath(filePath) {
  if (typeof filePath !== 'string') return false;
  return /^assets\/img\/uploads\/[a-zA-Z0-9._-]+$/.test(filePath);
}

async function githubRequest(url, token, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: {
      'Authorization': `Bearer ${token}`,
      'Accept': 'application/vnd.github.v3+json',
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });

  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : {};
  } catch (e) {
    data = { message: text };
  }

  if (!res.ok) {
    const err = new Error(data.message || `GitHub API error (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  // 1. Verify authenticated admin session
  const sessionToken = extractBearerToken(req);
  const session = verifySessionToken(sessionToken);
  if (!session) {
    return res.status(401).json({
      code: 'SESSION_EXPIRED',
      error: 'Tu sesión expiró o no está autorizada. Por favor cerrá sesión y volvé a ingresar.'
    });
  }

  // 2. Verify server GitHub token
  const ghToken = (process.env.GITHUB_TOKEN || '').trim();
  if (!ghToken) {
    return res.status(503).json({
      code: 'MISSING_GITHUB_TOKEN',
      error: 'Falta configurar GITHUB_TOKEN en las variables de entorno de Vercel.'
    });
  }

  const body = req.body || {};
  const action = body.action || 'commit_all';
  const baseApi = `https://api.github.com/repos/${OWNER}/${REPO}`;

  try {
    // Action A: Upload a single image as a Git blob (avoids hitting Vercel 4.5MB body limit)
    if (action === 'upload_blob') {
      const { path: filePath, base64 } = body;
      if (!isAllowedUploadPath(filePath)) {
        return res.status(400).json({ error: `Ruta de imagen no permitida: ${filePath}` });
      }
      if (!base64 || typeof base64 !== 'string') {
        return res.status(400).json({ error: 'Faltan datos de imagen base64.' });
      }

      const cleanBase64 = base64.replace(/^data:[^;]+;base64,/, '');
      const blobRes = await githubRequest(`${baseApi}/git/blobs`, ghToken, {
        method: 'POST',
        body: JSON.stringify({
          content: cleanBase64,
          encoding: 'base64'
        })
      });

      return res.status(200).json({
        success: true,
        path: filePath,
        sha: blobRes.sha
      });
    }

    // Action B: Atomic commit of uploaded image blobs + JSON files
    if (action === 'commit_all') {
      const blobs = Array.isArray(body.blobs) ? body.blobs : [];
      const files = Array.isArray(body.files) ? body.files : [];
      const commitMessage = body.message || `Actualización desde Panel de Administración (${session.user})`;

      if (files.length === 0 && blobs.length === 0) {
        return res.status(400).json({ error: 'No se enviaron archivos para publicar.' });
      }

      // Validate paths before creating anything
      for (const b of blobs) {
        if (!isAllowedUploadPath(b.path) || !b.sha) {
          return res.status(400).json({ error: `Blob inválido: ${b && b.path}` });
        }
      }
      for (const f of files) {
        if (!ALLOWED_TEXT_FILES.has(f.path) || typeof f.content !== 'string') {
          return res.status(400).json({ error: `Archivo no permitido: ${f && f.path}` });
        }
      }

      // Get current HEAD commit and base tree
      const refData = await githubRequest(`${baseApi}/git/ref/heads/${BRANCH}?t=${Date.now()}`, ghToken);
      const latestCommitSha = refData.object.sha;
      const commitData = await githubRequest(`${baseApi}/git/commits/${latestCommitSha}`, ghToken);
      const baseTreeSha = commitData.tree.sha;

      const treeEntries = [];

      // Add pre-uploaded image blobs
      for (const b of blobs) {
        treeEntries.push({
          path: b.path,
          mode: '100644',
          type: 'blob',
          sha: b.sha
        });
      }

      // Create blobs for JSON files and add to tree
      for (const f of files) {
        const textBlob = await githubRequest(`${baseApi}/git/blobs`, ghToken, {
          method: 'POST',
          body: JSON.stringify({
            content: Buffer.from(f.content, 'utf8').toString('base64'),
            encoding: 'base64'
          })
        });
        treeEntries.push({
          path: f.path,
          mode: '100644',
          type: 'blob',
          sha: textBlob.sha
        });
      }

      // Create new tree
      const newTree = await githubRequest(`${baseApi}/git/trees`, ghToken, {
        method: 'POST',
        body: JSON.stringify({
          base_tree: baseTreeSha,
          tree: treeEntries
        })
      });

      // Create single atomic commit
      const newCommit = await githubRequest(`${baseApi}/git/commits`, ghToken, {
        method: 'POST',
        body: JSON.stringify({
          message: commitMessage,
          tree: newTree.sha,
          parents: [latestCommitSha]
        })
      });

      // Update main branch ref
      await githubRequest(`${baseApi}/git/refs/heads/${BRANCH}`, ghToken, {
        method: 'PATCH',
        body: JSON.stringify({
          sha: newCommit.sha,
          force: false
        })
      });

      return res.status(200).json({
        success: true,
        commitSha: newCommit.sha,
        uploadedImages: blobs.length,
        updatedFiles: files.map(f => f.path)
      });
    }

    return res.status(400).json({ error: `Acción no soportada: ${action}` });
  } catch (err) {
    console.error('Error en /api/publish:', err);
    const status = err.status === 401 || err.status === 403 ? 502 : 500;
    return res.status(status).json({
      error: err.message || 'Error publicando cambios en GitHub'
    });
  }
};
