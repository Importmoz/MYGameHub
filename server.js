'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// Load local .env file if present (zero dependencies)
(function loadEnvFile() {
  const envPath = path.join(__dirname, '.env');
  try {
    if (!fs.existsSync(envPath)) return;
    const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const k = trimmed.slice(0, eq).trim();
      let v = trimmed.slice(eq + 1).trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }
      if (!process.env[k]) process.env[k] = v;
    }
  } catch {}
})();

const PORT = parseInt(process.env.PORT || '3000', 10);
const HOST = process.env.HOST || '0.0.0.0';
const ADMIN_PIN = (process.env.ADMIN_PIN || '').trim();
const POCKETBASE_URL = (process.env.POCKETBASE_URL || 'http://127.0.0.1:8090').trim().replace(/\/+$/, '');
const MAX_UPLOAD_BYTES = 15 * 1024 * 1024; // 15 MB

const ROOT_DIR = __dirname;
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const GAMES_DIR = path.join(ROOT_DIR, 'games');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const BACKUPS_DIR = path.join(DATA_DIR, 'backups');
const CATALOG_FILE = path.join(GAMES_DIR, 'catalog.json');
const STATS_FILE = path.join(DATA_DIR, 'stats.json');
const STUDIO_CONFIG_FILE = path.join(DATA_DIR, 'studio-config.json');

fs.mkdirSync(GAMES_DIR, { recursive: true });
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(BACKUPS_DIR, { recursive: true });

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.wasm': 'application/wasm',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8'
};

const COMPRESSIBLE_EXTS = new Set(['.html', '.htm', '.js', '.mjs', '.css', '.json', '.svg', '.txt']);

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath, data) {
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

function slugToTitle(slug) {
  return slug
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function sanitizeSlug(raw) {
  return String(raw || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

function safeResolve(baseDir, relPath) {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, relPath);
  if (resolvedTarget !== resolvedBase && !resolvedTarget.startsWith(resolvedBase + path.sep)) {
    return null;
  }
  return resolvedTarget;
}

function loadStats() {
  return readJsonSafe(STATS_FILE, {});
}

function saveStats(stats) {
  writeJsonAtomic(STATS_FILE, stats);
}

function discoverGames() {
  const catalogList = readJsonSafe(CATALOG_FILE, []);
  const metaById = new Map();
  if (Array.isArray(catalogList)) {
    for (const item of catalogList) {
      if (item && item.id) metaById.set(item.id, item);
    }
  }
  const stats = loadStats();
  const discovered = new Map();

  let entries = [];
  try {
    entries = fs.readdirSync(GAMES_DIR, { withFileTypes: true });
  } catch {
    entries = [];
  }

  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === 'catalog.json') continue;

    if (entry.isDirectory()) {
      const indexHtml = path.join(GAMES_DIR, entry.name, 'index.html');
      if (fs.existsSync(indexHtml)) {
        const id = entry.name;
        const stat = fs.statSync(indexHtml);
        discovered.set(id, {
          id,
          entryUrl: `/games/${encodeURIComponent(id)}/index.html`,
          playUrl: `/play/${encodeURIComponent(id)}`,
          sizeBytes: stat.size,
          updatedAt: stat.mtime.toISOString(),
          storageType: 'folder'
        });
      }
    } else if (entry.isFile() && /\.html?$/i.test(entry.name)) {
      const baseName = entry.name.replace(/\.html?$/i, '');
      const id = sanitizeSlug(baseName) || baseName;
      const fullPath = path.join(GAMES_DIR, entry.name);
      const stat = fs.statSync(fullPath);
      if (!discovered.has(id)) {
        discovered.set(id, {
          id,
          entryUrl: `/games/${encodeURIComponent(entry.name)}`,
          playUrl: `/play/${encodeURIComponent(id)}`,
          sizeBytes: stat.size,
          updatedAt: stat.mtime.toISOString(),
          storageType: 'file'
        });
      }
    }
  }

  const games = [];
  for (const [id, fileInfo] of discovered.entries()) {
    const meta = metaById.get(id) || {};
    const st = stats[id] || { plays: 0, lastPlayed: null };
    games.push({
      id,
      title: meta.title || slugToTitle(id),
      subtitle: meta.subtitle || 'Jogo WebGL / HTML5',
      description: meta.description || 'Jogo pronto a jogar diretamente no navegador.',
      genre: meta.genre || 'Arcade',
      tags: Array.isArray(meta.tags) ? meta.tags : ['HTML5', 'Navegador'],
      badge: meta.badge || '',
      icon: meta.icon || '🎮',
      accent: meta.accent || '#38bdf8',
      gradient: meta.gradient || 'linear-gradient(135deg, #0f172a 0%, #1e3a8a 55%, #0284c7 100%)',
      controls: meta.controls || 'Teclado / Rato / Gamepad',
      featured: Boolean(meta.featured),
      entryUrl: fileInfo.entryUrl,
      playUrl: fileInfo.playUrl,
      sizeBytes: fileInfo.sizeBytes,
      updatedAt: fileInfo.updatedAt,
      plays: st.plays || 0,
      lastPlayed: st.lastPlayed || null
    });
  }

  games.sort((a, b) => {
    if (a.featured !== b.featured) return a.featured ? -1 : 1;
    return a.title.localeCompare(b.title, 'pt');
  });

  return games;
}

function sendJson(req, res, statusCode, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  const acceptsGzip = (req.headers['accept-encoding'] || '').includes('gzip');
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  };
  if (acceptsGzip && body.length > 512) {
    zlib.gzip(body, (err, compressed) => {
      if (err) {
        res.writeHead(statusCode, { ...headers, 'Content-Length': body.length });
        res.end(body);
        return;
      }
      res.writeHead(statusCode, {
        ...headers,
        'Content-Encoding': 'gzip',
        'Content-Length': compressed.length
      });
      res.end(compressed);
    });
  } else {
    res.writeHead(statusCode, { ...headers, 'Content-Length': body.length });
    res.end(body);
  }
}

function serveFile(req, res, filePath, cacheControl = 'public, max-age=300') {
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 - Ficheiro não encontrado');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const headers = {
      'Content-Type': contentType,
      'Cache-Control': cacheControl,
      'X-Content-Type-Options': 'nosniff'
    };

    if (req.method === 'HEAD') {
      res.writeHead(200, { ...headers, 'Content-Length': stat.size });
      res.end();
      return;
    }

    const acceptsGzip = (req.headers['accept-encoding'] || '').includes('gzip');
    if (acceptsGzip && COMPRESSIBLE_EXTS.has(ext) && stat.size > 1024) {
      res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip', 'Vary': 'Accept-Encoding' });
      fs.createReadStream(filePath).pipe(zlib.createGzip()).pipe(res);
    } else {
      res.writeHead(200, { ...headers, 'Content-Length': stat.size });
      fs.createReadStream(filePath).pipe(res);
    }
  });
}

function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function checkAdminPin(req) {
  if (!ADMIN_PIN) return true;
  const provided = String(req.headers['x-admin-pin'] || '').trim();
  return provided === ADMIN_PIN;
}

// ---------- DeepSeek AI Game Studio Helpers ----------
function getStudioConfig() {
  const saved = readJsonSafe(STUDIO_CONFIG_FILE, {});
  const apiKey = String(saved.apiKey || process.env.DEEPSEEK_API_KEY || '').trim();
  const baseUrl = String(saved.baseUrl || process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/v1').trim().replace(/\/+$/, '');
  const model = String(saved.model || process.env.DEEPSEEK_MODEL || 'deepseek-chat').trim();
  return { apiKey, baseUrl, model };
}

function getAvailableEngines() {
  return {
    canvas: true,
    threejs: fs.existsSync(path.join(PUBLIC_DIR, 'libs', 'three.min.js')),
    phaser: fs.existsSync(path.join(PUBLIC_DIR, 'libs', 'phaser.min.js'))
  };
}

function maskApiKey(key) {
  if (!key) return '';
  if (key.length <= 8) return '****';
  return `${key.slice(0, 5)}...${key.slice(-4)}`;
}

function backupGameFile(slug) {
  const indexFile = path.join(GAMES_DIR, slug, 'index.html');
  if (!fs.existsSync(indexFile)) return null;
  const gameBackupDir = path.join(BACKUPS_DIR, slug);
  fs.mkdirSync(gameBackupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupName = `${stamp}.html`;
  fs.copyFileSync(indexFile, path.join(gameBackupDir, backupName));
  // Keep at most 15 backups per game
  const all = fs.readdirSync(gameBackupDir).filter((f) => f.endsWith('.html')).sort();
  while (all.length > 15) {
    const oldest = all.shift();
    try { fs.unlinkSync(path.join(gameBackupDir, oldest)); } catch {}
  }
  return backupName;
}

function listBackups(slug) {
  const gameBackupDir = path.join(BACKUPS_DIR, slug);
  if (!fs.existsSync(gameBackupDir)) return [];
  return fs.readdirSync(gameBackupDir)
    .filter((f) => f.endsWith('.html'))
    .sort()
    .reverse();
}

function buildEngineGuidance(engine) {
  const engines = getAvailableEngines();
  if (engine === 'threejs' && engines.threejs) {
    return 'MOTOR OBRIGATÓRIO: Use Three.js 3D local com <script src="/libs/three.min.js"></script> (window.THREE). ZERO CDNs externos. Crie iluminação 3D rica, sombras, câmara dinâmica e geometrias 3D procedurais.';
  }
  if (engine === 'phaser' && engines.phaser) {
    return 'MOTOR OBRIGATÓRIO: Use Phaser 3 local com <script src="/libs/phaser.min.js"></script> (window.Phaser). ZERO CDNs externos. Gere texturas procedurais via Graphics.generateTexture() para que funcione 100% offline.';
  }
  if (engine === 'canvas') {
    return 'MOTOR OBRIGATÓRIO: HTML5 Canvas 2D puro, 100% autónomo num único ficheiro, ZERO CDNs externos.';
  }
  const available = ['HTML5 Canvas 2D puro'];
  if (engines.threejs) available.push('Three.js 3D local (<script src="/libs/three.min.js"></script>)');
  if (engines.phaser) available.push('Phaser 3 local (<script src="/libs/phaser.min.js"></script>)');
  return `MOTORES DISPONÍVEIS 100% OFFLINE: ${available.join(', ')}. Escolha o melhor para este jogo (ex: Three.js local para 3D, Phaser 3 local ou Canvas 2D para 2D). NUNCA use CDNs externos.`;
}

function getStageSystemPrompt(stage, engine) {
  const engRule = buildEngineGuidance(engine);
  const coreRules = [
    'És o Arquiteto e Programador Sénior de Jogos do Arcade Hub (MYGameHub). Responde SEMPRE em Português.',
    engRule,
    'Requisitos obrigatórios de todos os jogos: 100% offline (sem CDNs externos), áudio procedural via Web Audio API com botão de som, suporte completo a Teclado (WASD/Setas) + Rato + Gamepad (navigator.getGamepads()), Pausa (ESC/P + botão), Menu com dificuldades (Fácil/Normal/Difícil), níveis/missões + Modo Infinito, Loja/Upgrades com moedas, medalhas e recordes em localStorage com try/catch, screen shake, partículas e 0 erros na consola.'
  ].join('\n');

  if (stage === 'understand') {
    return `${coreRules}\n\nFASE 1 — ENTENDER E PERGUNTAR:\nAnalisa a descrição e eventuais imagens enviadas pelo utilizador. Resume brevemente o que entendeste em 2-3 linhas e faz 3 a 5 perguntas curtas, numeradas e práticas (estilo visual, ritmo/câmara, mecânica especial, controlos preferidos) para fechar o conceito antes de planear. Não escrevas código ainda.`;
  }
  if (stage === 'plan') {
    return `${coreRules}\n\nFASE 2 — PLANEAR E CONFIRMAR:\nCom base na conversa e nas imagens, apresenta um Plano de Jogo claro e organizado em Português contendo:\n- **Título & Slug sugerido**\n- **Motor escolhido** (Three.js 3D local / Phaser 3 local / Canvas 2D)\n- **Estilo Visual & Atmosfera**\n- **Mecânicas Principais & Controlos (Teclado + Joystick)**\n- **Progressão (Níveis + Modo Infinito + Loja/Upgrades)**\nTermina perguntando explicitamente se o utilizador confirma o plano para gerar o jogo ou se quer ajustar algo. Não escrevas o código HTML ainda.`;
  }
  if (stage === 'generate') {
    return `${coreRules}\n\nFASE 3 — GERAR JOGO COMPLETO:\nGera o jogo completo, funcional e polido seguindo o plano aprovado.\nResponde OBRIGATORIAMENTE com dois blocos:\n1. Um bloco \`\`\`json com os metadados do catálogo: {"title":"...","slug":"...","subtitle":"...","description":"...","genre":"...","tags":["..."],"badge":"...","icon":"🎮","accent":"#38bdf8","gradient":"linear-gradient(135deg, #082f49 0%, #0369a1 50%, #1d4ed8 100%)","controls":"..."}\n2. Um bloco \`\`\`html com o ficheiro index.html COMPLETO (de <!DOCTYPE html> até </html>), sem cortes nem placeholders ("// TODO").`;
  }
  return `${coreRules}\n\nFASE 4 — REVER E MELHORAR JOGO EXISTENTE:\nReceberás o código atual do jogo + o pedido de melhoria do utilizador (e eventuais screenshots). Mantém tudo o que já funciona bem e aplica as melhorias pedidas com cuidado.\nResponde com um breve resumo do que melhoraste seguido de um bloco \`\`\`html contendo o ficheiro index.html COMPLETO atualizado (de <!DOCTYPE html> até </html>), sem cortes.`;
}

function extractCodeBlock(text, lang) {
  const re = new RegExp('```' + lang + '\\s*([\\s\\S]*?)```', 'i');
  const m = text.match(re);
  return m ? m[1].trim() : '';
}

async function callDeepSeekApi({ messages, maxTokens = 8192, temperature = 0.6 }) {
  const cfg = getStudioConfig();
  if (!cfg.apiKey) {
    const err = new Error('DEEPSEEK_API_KEY não configurada. Configure na janela ⚙️ Config DeepSeek ou no ficheiro .env.');
    err.statusCode = 400;
    throw err;
  }

  const endpoint = `${cfg.baseUrl}/chat/completions`;
  const doFetch = async (msgs) => {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${cfg.apiKey}`
      },
      body: JSON.stringify({
        model: cfg.model,
        messages: msgs,
        max_tokens: maxTokens,
        temperature
      }),
      signal: AbortSignal.timeout(180000)
    });
    const text = await response.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { ok: response.ok, status: response.status, json, text };
  };

  let res = await doFetch(messages);

  // Graceful fallback if the configured model does not support image_url blocks
  if (!res.ok && res.status === 400 && /image|vision|multimodal|content/i.test(res.text || '')) {
    const textOnlyMessages = messages.map((m) => {
      if (!Array.isArray(m.content)) return m;
      const textParts = m.content.filter((p) => p.type === 'text').map((p) => p.text).join('\n');
      const imgCount = m.content.filter((p) => p.type === 'image_url').length;
      return {
        role: m.role,
        content: imgCount > 0 ? `${textParts}\n[Nota: ${imgCount} imagem(ns) anexada(s), mas o modelo ${cfg.model} aceitou apenas texto.]` : textParts
      };
    });
    res = await doFetch(textOnlyMessages);
  }

  if (!res.ok) {
    const msg = res.json?.error?.message || res.text?.slice(0, 300) || `HTTP ${res.status}`;
    const err = new Error(`Erro DeepSeek (${res.status}): ${msg}`);
    err.statusCode = res.status >= 400 && res.status < 600 ? res.status : 502;
    throw err;
  }

  const content = res.json?.choices?.[0]?.message?.content || '';
  if (!content) {
    const err = new Error('A API DeepSeek devolveu uma resposta vazia.');
    err.statusCode = 502;
    throw err;
  }
  return { content, model: res.json?.model || cfg.model, usage: res.json?.usage || null };
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = decodeURIComponent(urlObj.pathname);

    // Health check
    if (pathname === '/api/health' && req.method === 'GET') {
      const games = discoverGames();
      return sendJson(req, res, 200, {
        ok: true,
        service: 'game-hub-vps',
        uptimeSec: Math.round(process.uptime()),
        gamesCount: games.length,
        adminPinProtected: Boolean(ADMIN_PIN),
        pocketbaseConfigured: Boolean(POCKETBASE_URL)
      });
    }

    // PocketBase Cloud Status check
    if (pathname === '/api/cloud/status' && req.method === 'GET') {
      let online = false;
      try {
        const pbRes = await fetch(`${POCKETBASE_URL}/api/health`, { signal: AbortSignal.timeout(1500) });
        online = pbRes.ok;
      } catch {
        online = false;
      }
      return sendJson(req, res, 200, {
        provider: 'pocketbase',
        online,
        adminUiPath: '/pb/_/'
      });
    }

    // Reverse proxy /pb/* -> PocketBase (same-origin, zero CORS issues)
    if (pathname === '/pb' || pathname.startsWith('/pb/')) {
      const subPath = pathname.slice(3) || '/';
      const targetUrl = `${POCKETBASE_URL}${subPath}${urlObj.search || ''}`;
      try {
        const headers = {};
        for (const h of ['authorization', 'content-type', 'accept', 'user-agent']) {
          if (req.headers[h]) headers[h] = req.headers[h];
        }
        const hasBody = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
        const bodyBuf = hasBody ? Buffer.from(await readBody(req, MAX_UPLOAD_BYTES), 'utf8') : undefined;
        const pbRes = await fetch(targetUrl, {
          method: req.method,
          headers,
          body: bodyBuf,
          signal: AbortSignal.timeout(15000)
        });
        const respBuf = Buffer.from(await pbRes.arrayBuffer());
        const outHeaders = { 'Cache-Control': 'no-store' };
        const ct = pbRes.headers.get('content-type');
        if (ct) outHeaders['Content-Type'] = ct;
        outHeaders['Content-Length'] = respBuf.length;
        res.writeHead(pbRes.status, outHeaders);
        res.end(respBuf);
      } catch {
        return sendJson(req, res, 503, {
          error: 'PocketBase offline. Inicie o serviço PocketBase (Docker Compose ou binário local na porta 8090).'
        });
      }
      return;
    }

    // List catalog
    if (pathname === '/api/games' && req.method === 'GET') {
      const games = discoverGames();
      const totalPlays = games.reduce((sum, g) => sum + (g.plays || 0), 0);
      return sendJson(req, res, 200, {
        games,
        totalPlays,
        adminPinRequired: Boolean(ADMIN_PIN)
      });
    }

    // Record play
    const playMatch = pathname.match(/^\/api\/games\/([^/]+)\/play$/);
    if (playMatch && req.method === 'POST') {
      const gameId = playMatch[1];
      const games = discoverGames();
      if (!games.some((g) => g.id === gameId)) {
        return sendJson(req, res, 404, { error: 'Jogo não encontrado' });
      }
      const stats = loadStats();
      const prev = stats[gameId] || { plays: 0, lastPlayed: null };
      stats[gameId] = {
        plays: (prev.plays || 0) + 1,
        lastPlayed: new Date().toISOString()
      };
      saveStats(stats);
      return sendJson(req, res, 200, { ok: true, id: gameId, stats: stats[gameId] });
    }

    // Upload new single-file HTML game
    if (pathname === '/api/upload' && req.method === 'POST') {
      if (!checkAdminPin(req)) {
        return sendJson(req, res, 401, { error: 'PIN de administrador inválido ou em falta.' });
      }
      let raw;
      try {
        raw = await readBody(req, MAX_UPLOAD_BYTES);
      } catch (e) {
        if (e.message === 'PAYLOAD_TOO_LARGE') {
          return sendJson(req, res, 413, { error: 'Ficheiro excede o limite de 15 MB.' });
        }
        throw e;
      }

      let payload;
      try {
        payload = JSON.parse(raw);
      } catch {
        return sendJson(req, res, 400, { error: 'JSON inválido.' });
      }

      const title = String(payload.title || '').trim();
      const htmlContent = String(payload.htmlContent || '');
      const slug = sanitizeSlug(payload.slug || title);

      if (!title || !slug) {
        return sendJson(req, res, 400, { error: 'Indique um título válido para o jogo.' });
      }
      if (!htmlContent || htmlContent.length < 32) {
        return sendJson(req, res, 400, { error: 'Conteúdo HTML do jogo inválido ou vazio.' });
      }

      const targetDir = safeResolve(GAMES_DIR, slug);
      if (!targetDir || targetDir === path.resolve(GAMES_DIR)) {
        return sendJson(req, res, 400, { error: 'Identificador (slug) inválido.' });
      }

      fs.mkdirSync(targetDir, { recursive: true });
      fs.writeFileSync(path.join(targetDir, 'index.html'), htmlContent, 'utf8');

      const catalog = readJsonSafe(CATALOG_FILE, []);
      const filtered = Array.isArray(catalog) ? catalog.filter((item) => item && item.id !== slug) : [];
      const tags = String(payload.tags || '')
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean)
        .slice(0, 6);

      filtered.push({
        id: slug,
        title,
        subtitle: String(payload.subtitle || 'Jogo Web HTML5').trim(),
        description: String(payload.description || 'Adicionado ao catálogo pelo painel do servidor.').trim(),
        genre: String(payload.genre || 'Arcade').trim(),
        tags: tags.length ? tags : ['HTML5', 'Arcade'],
        badge: String(payload.badge || 'NOVO').trim(),
        icon: String(payload.icon || '🕹️').trim() || '🕹️',
        accent: String(payload.accent || '#38bdf8').trim(),
        gradient: String(payload.gradient || 'linear-gradient(135deg, #0f172a 0%, #1d4ed8 55%, #06b6d4 100%)').trim(),
        controls: String(payload.controls || 'Teclado / Rato').trim(),
        featured: Boolean(payload.featured)
      });
      writeJsonAtomic(CATALOG_FILE, filtered);

      const game = discoverGames().find((g) => g.id === slug);
      return sendJson(req, res, 201, { ok: true, game });
    }

    // Delete game
    const delMatch = pathname.match(/^\/api\/games\/([^/]+)$/);
    if (delMatch && req.method === 'DELETE') {
      if (!checkAdminPin(req)) {
        return sendJson(req, res, 401, { error: 'PIN de administrador inválido ou em falta.' });
      }
      const slug = sanitizeSlug(delMatch[1]);
      if (!slug) return sendJson(req, res, 400, { error: 'ID inválido.' });

      const dirPath = safeResolve(GAMES_DIR, slug);
      const htmlPath = safeResolve(GAMES_DIR, `${slug}.html`);
      let removed = false;
      if (dirPath && fs.existsSync(dirPath) && fs.statSync(dirPath).isDirectory()) {
        fs.rmSync(dirPath, { recursive: true, force: true });
        removed = true;
      } else if (htmlPath && fs.existsSync(htmlPath) && fs.statSync(htmlPath).isFile()) {
        fs.unlinkSync(htmlPath);
        removed = true;
      }
      if (!removed) return sendJson(req, res, 404, { error: 'Jogo não encontrado.' });

      const catalog = readJsonSafe(CATALOG_FILE, []);
      if (Array.isArray(catalog)) {
        writeJsonAtomic(CATALOG_FILE, catalog.filter((item) => item && item.id !== slug));
      }
      return sendJson(req, res, 200, { ok: true, id: slug });
    }

    // ---------- DeepSeek AI Game Studio API ----------
    if (pathname === '/api/studio/config' && req.method === 'GET') {
      const cfg = getStudioConfig();
      return sendJson(req, res, 200, {
        configured: Boolean(cfg.apiKey),
        apiKeyMasked: maskApiKey(cfg.apiKey),
        baseUrl: cfg.baseUrl,
        model: cfg.model,
        engines: getAvailableEngines(),
        adminPinRequired: Boolean(ADMIN_PIN)
      });
    }

    if (pathname === '/api/studio/config' && req.method === 'POST') {
      if (!checkAdminPin(req)) {
        return sendJson(req, res, 401, { error: 'PIN de administrador inválido ou em falta.' });
      }
      const raw = await readBody(req, 1024 * 64);
      let body;
      try { body = JSON.parse(raw); } catch { return sendJson(req, res, 400, { error: 'JSON inválido.' }); }
      const prev = readJsonSafe(STUDIO_CONFIG_FILE, {});
      const next = {
        apiKey: body.apiKey !== undefined && String(body.apiKey).trim() !== '' ? String(body.apiKey).trim() : (prev.apiKey || ''),
        baseUrl: body.baseUrl ? String(body.baseUrl).trim().replace(/\/+$/, '') : (prev.baseUrl || 'https://api.deepseek.com/v1'),
        model: body.model ? String(body.model).trim() : (prev.model || 'deepseek-chat')
      };
      writeJsonAtomic(STUDIO_CONFIG_FILE, next);
      const cfg = getStudioConfig();
      return sendJson(req, res, 200, {
        ok: true,
        configured: Boolean(cfg.apiKey),
        apiKeyMasked: maskApiKey(cfg.apiKey),
        baseUrl: cfg.baseUrl,
        model: cfg.model
      });
    }

    const backupsMatch = pathname.match(/^\/api\/studio\/backups\/([^/]+)$/);
    if (backupsMatch && req.method === 'GET') {
      const slug = sanitizeSlug(backupsMatch[1]);
      if (!slug) return sendJson(req, res, 400, { error: 'ID inválido.' });
      return sendJson(req, res, 200, { id: slug, backups: listBackups(slug) });
    }

    const restoreMatch = pathname.match(/^\/api\/studio\/restore\/([^/]+)$/);
    if (restoreMatch && req.method === 'POST') {
      if (!checkAdminPin(req)) {
        return sendJson(req, res, 401, { error: 'PIN de administrador inválido ou em falta.' });
      }
      const slug = sanitizeSlug(restoreMatch[1]);
      const backups = listBackups(slug);
      if (!backups.length) return sendJson(req, res, 404, { error: 'Sem versões anteriores para restaurar.' });
      const latest = backups[0];
      const src = safeResolve(path.join(BACKUPS_DIR, slug), latest);
      const dstDir = safeResolve(GAMES_DIR, slug);
      if (!src || !dstDir || !fs.existsSync(src)) return sendJson(req, res, 404, { error: 'Backup não encontrado.' });
      fs.mkdirSync(dstDir, { recursive: true });
      fs.copyFileSync(src, path.join(dstDir, 'index.html'));
      try { fs.unlinkSync(src); } catch {}
      return sendJson(req, res, 200, { ok: true, id: slug, restoredFrom: latest, remainingBackups: listBackups(slug).length });
    }

    if (pathname === '/api/studio/chat' && req.method === 'POST') {
      if (!checkAdminPin(req)) {
        return sendJson(req, res, 401, { error: 'PIN de administrador inválido ou em falta.' });
      }
      let raw;
      try {
        raw = await readBody(req, MAX_UPLOAD_BYTES);
      } catch (e) {
        if (e.message === 'PAYLOAD_TOO_LARGE') return sendJson(req, res, 413, { error: 'Pedido excede 15 MB.' });
        throw e;
      }
      let body;
      try { body = JSON.parse(raw); } catch { return sendJson(req, res, 400, { error: 'JSON inválido.' }); }

      const stage = ['understand', 'plan', 'generate', 'review'].includes(body.stage) ? body.stage : 'understand';
      const engine = ['auto', 'threejs', 'phaser', 'canvas'].includes(body.engine) ? body.engine : 'auto';
      const history = Array.isArray(body.history) ? body.history.slice(-12) : [];
      const userText = String(body.message || '').trim();
      const images = Array.isArray(body.images) ? body.images.slice(0, 4) : [];
      const targetGameId = sanitizeSlug(body.targetGameId || '');

      if (!userText && stage !== 'plan' && stage !== 'generate') {
        return sendJson(req, res, 400, { error: 'Escreva uma mensagem ou instrução para a IA.' });
      }

      const apiMessages = [{ role: 'system', content: getStageSystemPrompt(stage, engine) }];

      for (const h of history) {
        if (!h || !h.role || !h.content) continue;
        apiMessages.push({
          role: h.role === 'assistant' ? 'assistant' : 'user',
          content: String(h.content).slice(0, 12000)
        });
      }

      let finalUserPrompt = userText;
      if (stage === 'plan' && !finalUserPrompt) {
        finalUserPrompt = 'Com base em tudo o que discutimos, cria o plano estruturado do jogo para eu confirmar.';
      } else if (stage === 'generate' && !finalUserPrompt) {
        finalUserPrompt = 'Plano confirmado! Gera agora o ficheiro index.html completo do jogo e os metadados JSON.';
      } else if (stage === 'review' && targetGameId) {
        const gameFile = safeResolve(GAMES_DIR, path.join(targetGameId, 'index.html'));
        if (gameFile && fs.existsSync(gameFile)) {
          const existingHtml = fs.readFileSync(gameFile, 'utf8');
          const truncated = existingHtml.length > 90000 ? `${existingHtml.slice(0, 90000)}\n<!-- truncado -->` : existingHtml;
          finalUserPrompt = `Jogo atual (${targetGameId}):\n\`\`\`html\n${truncated}\n\`\`\`\n\nPedido de melhoria do utilizador:\n${userText}`;
        }
      }

      if (images.length > 0) {
        const parts = [{ type: 'text', text: finalUserPrompt || 'Analisa estas imagens de referência.' }];
        for (const img of images) {
          if (img && typeof img.dataUrl === 'string' && img.dataUrl.startsWith('data:image/')) {
            parts.push({ type: 'image_url', image_url: { url: img.dataUrl } });
          }
        }
        apiMessages.push({ role: 'user', content: parts });
      } else {
        apiMessages.push({ role: 'user', content: finalUserPrompt });
      }

      try {
        const aiRes = await callDeepSeekApi({
          messages: apiMessages,
          maxTokens: (stage === 'generate' || stage === 'review') ? 8192 : 2048,
          temperature: (stage === 'generate' || stage === 'review') ? 0.35 : 0.65
        });

        let savedGame = null;
        let backupName = null;
        let replyText = aiRes.content;

        if (stage === 'generate' || stage === 'review') {
          let htmlCode = extractCodeBlock(aiRes.content, 'html');
          if (!htmlCode && /<!DOCTYPE html>/i.test(aiRes.content)) {
            const startIdx = aiRes.content.search(/<!DOCTYPE html>/i);
            htmlCode = aiRes.content.slice(startIdx).trim();
          }

          if (htmlCode && htmlCode.length > 200) {
            const metaRaw = extractCodeBlock(aiRes.content, 'json');
            let meta = {};
            if (metaRaw) {
              try { meta = JSON.parse(metaRaw); } catch {}
            }

            const slug = targetGameId || sanitizeSlug(meta.slug || meta.title || `jogo-ia-${Date.now().toString(36)}`);
            const targetDir = safeResolve(GAMES_DIR, slug);
            if (targetDir && targetDir !== path.resolve(GAMES_DIR)) {
              backupName = backupGameFile(slug);
              fs.mkdirSync(targetDir, { recursive: true });
              fs.writeFileSync(path.join(targetDir, 'index.html'), htmlCode, 'utf8');

              // Update catalog.json (preserve existing metadata on review)
              const catalog = readJsonSafe(CATALOG_FILE, []);
              const list = Array.isArray(catalog) ? catalog : [];
              const existingMeta = list.find((item) => item && item.id === slug) || {};
              const filtered = list.filter((item) => item && item.id !== slug);
              filtered.push({
                id: slug,
                title: String(meta.title || existingMeta.title || slugToTitle(slug)).trim(),
                subtitle: String(meta.subtitle || existingMeta.subtitle || 'Criado com Estúdio IA DeepSeek').trim(),
                description: String(meta.description || existingMeta.description || 'Jogo gerado e melhorado no Estúdio IA.').trim(),
                genre: String(meta.genre || existingMeta.genre || 'Arcade').trim(),
                tags: Array.isArray(meta.tags) && meta.tags.length ? meta.tags.slice(0, 6) : (existingMeta.tags || ['IA DeepSeek', 'HTML5']),
                badge: String(meta.badge || existingMeta.badge || (engine === 'threejs' ? 'THREE.JS 3D' : engine === 'phaser' ? 'PHASER 3' : 'IA STUDIO')).trim(),
                icon: String(meta.icon || existingMeta.icon || '✨').trim(),
                accent: String(meta.accent || existingMeta.accent || '#38bdf8').trim(),
                gradient: String(meta.gradient || existingMeta.gradient || 'linear-gradient(135deg, #0f172a 0%, #1d4ed8 55%, #06b6d4 100%)').trim(),
                controls: String(meta.controls || existingMeta.controls || 'Teclado / Rato / Gamepad').trim(),
                featured: Boolean(existingMeta.featured)
              });
              writeJsonAtomic(CATALOG_FILE, filtered);
              savedGame = discoverGames().find((g) => g.id === slug) || null;
              // Clean verbose code block from chat bubble reply
              replyText = aiRes.content.replace(/```html[\s\S]*?```/gi, '').replace(/```json[\s\S]*?```/gi, '').trim()
                || `✅ Jogo **${savedGame?.title || slug}** guardado e pronto na pré-visualização!`;
            }
          }
        }

        return sendJson(req, res, 200, {
          ok: true,
          stage,
          model: aiRes.model,
          reply: replyText,
          game: savedGame,
          backupName,
          backupsCount: savedGame ? listBackups(savedGame.id).length : 0
        });
      } catch (err) {
        return sendJson(req, res, err.statusCode || 500, { error: err.message || 'Erro ao comunicar com a DeepSeek.' });
      }
    }

    // Direct play redirect (/play/:id -> game entry)
    const directPlayMatch = pathname.match(/^\/play\/([^/]+)$/);
    if (directPlayMatch && (req.method === 'GET' || req.method === 'HEAD')) {
      const game = discoverGames().find((g) => g.id === directPlayMatch[1]);
      if (!game) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Jogo não encontrado');
        return;
      }
      res.writeHead(302, { Location: game.entryUrl });
      res.end();
      return;
    }

    // Serve game files (/games/...)
    if (pathname.startsWith('/games/') && (req.method === 'GET' || req.method === 'HEAD')) {
      const rel = pathname.slice('/games/'.length);
      if (rel === 'catalog.json' || rel.startsWith('.')) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Acesso negado');
        return;
      }
      const resolved = safeResolve(GAMES_DIR, rel);
      if (!resolved) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Caminho inválido');
        return;
      }
      let target = resolved;
      if (fs.existsSync(target) && fs.statSync(target).isDirectory()) {
        target = path.join(target, 'index.html');
      }
      // Inject universal Hub runtime (audio auto-unlock + gamepad rumble) into game HTML files
      if (target.toLowerCase().endsWith('.html') && fs.existsSync(target)) {
        try {
          let html = fs.readFileSync(target, 'utf8');
          const tag = '<script src="/hub-runtime.js"></script>';
          if (!html.includes('/hub-runtime.js')) {
            if (/<head[^>]*>/i.test(html)) {
              html = html.replace(/<head([^>]*)>/i, `<head$1>\n${tag}`);
            } else {
              html = `${tag}\n${html}`;
            }
          }
          const buf = Buffer.from(html, 'utf8');
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Length': buf.length,
            'Cache-Control': 'no-cache'
          });
          if (req.method === 'HEAD') res.end();
          else res.end(buf);
          return;
        } catch {}
      }
      return serveFile(req, res, target, 'no-cache');
    }

    // Serve dashboard static files
    if (req.method === 'GET' || req.method === 'HEAD') {
      const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const resolved = safeResolve(PUBLIC_DIR, rel);
      if (!resolved) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Caminho inválido');
        return;
      }
      return serveFile(req, res, resolved, rel === 'index.html' ? 'no-cache' : 'public, max-age=3600');
    }

    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Método não permitido');
  } catch (err) {
    console.error('[game-hub-vps] Error:', err);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Erro interno do servidor' }));
    }
  }
});

server.listen(PORT, HOST, () => {
  const games = discoverGames();
  console.log(`=======================================================`);
  console.log(`🎮 Game Hub VPS ativo em http://${HOST}:${PORT}`);
  console.log(`📂 Jogos encontrados no catálogo: ${games.length}`);
  console.log(`☁️  PocketBase Backend: ${POCKETBASE_URL} (proxy em /pb/)`);
  console.log(`🔒 Proteção ADMIN_PIN: ${ADMIN_PIN ? 'ATIVA' : 'DESATIVADA (defina ADMIN_PIN na VPS)'}`);
  console.log(`=======================================================`);
});
