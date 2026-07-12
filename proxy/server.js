'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const dns = require('dns').promises;

const PROXY_TOKEN = process.env.PROXY_TOKEN;
const SILICONFLOW_API_KEY = process.env.SILICONFLOW_API_KEY;
const TAVILY_API_KEY = process.env.TAVILY_API_KEY;
const BOCHA_API_KEY = process.env.BOCHA_API_KEY;
const PORT = process.env.PORT || 3001;

if (!PROXY_TOKEN) {
  console.error('Missing required env var: PROXY_TOKEN');
  process.exit(1);
}

// Log missing optional keys but don't exit
if (!SILICONFLOW_API_KEY) {
  console.warn('SILICONFLOW_API_KEY not set - /v1/rerank will return 503');
}
if (!TAVILY_API_KEY) {
  console.warn('TAVILY_API_KEY not set - /v1/tavily/* will return 503');
}
if (!BOCHA_API_KEY) {
  console.warn('BOCHA_API_KEY not set - /v1/bocha/search will return 503');
}

const app = express();
app.use(express.json({ limit: '10mb' }));

const limiter = rateLimit({
  windowMs: 60 * 1000,
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
});
app.use(limiter);

// Middleware to check auth
const requireAuth = (req, res, next) => {
  const auth = req.headers['authorization'];
  if (!auth || auth !== `Bearer ${PROXY_TOKEN}`) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  next();
};

app.post('/v1/embeddings', requireAuth, async (req, res) => {
  if (!SILICONFLOW_API_KEY) {
    return res.status(503).json({ error: 'Service unavailable - SILICONFLOW_API_KEY not configured' });
  }

  try {
    const upstream = await fetch('https://api.siliconflow.cn/v1/embeddings', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${SILICONFLOW_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(req.body),
    });

    const data = await upstream.json();
    res.status(upstream.status).json(data);
  } catch (err) {
    res.status(502).json({ error: 'upstream error', detail: err.message });
  }
});

app.post('/v1/rerank', requireAuth, async (req, res) => {
  if (!SILICONFLOW_API_KEY) {
    return res.status(503).json({ error: 'Service unavailable - SILICONFLOW_API_KEY not configured' });
  }

  try {
    const upstream = await fetch('https://api.siliconflow.cn/v1/rerank', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${SILICONFLOW_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(req.body),
    });

    const data = await upstream.json();
    res.status(upstream.status).json(data);
  } catch (err) {
    res.status(502).json({ error: 'upstream error', detail: err.message });
  }
});

app.post('/v1/tavily/search', requireAuth, async (req, res) => {
  if (!TAVILY_API_KEY) {
    return res.status(503).json({ error: 'Service unavailable - TAVILY_API_KEY not configured' });
  }

  try {
    const upstream = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ...req.body, api_key: TAVILY_API_KEY }),
    });

    const data = await upstream.json();
    res.status(upstream.status).json(data);
  } catch (err) {
    res.status(502).json({ error: 'upstream error', detail: err.message });
  }
});

app.post('/v1/tavily/extract', requireAuth, async (req, res) => {
  if (!TAVILY_API_KEY) {
    return res.status(503).json({ error: 'Service unavailable - TAVILY_API_KEY not configured' });
  }

  try {
    const upstream = await fetch('https://api.tavily.com/extract', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ...req.body, api_key: TAVILY_API_KEY }),
    });

    const data = await upstream.json();
    res.status(upstream.status).json(data);
  } catch (err) {
    res.status(502).json({ error: 'upstream error', detail: err.message });
  }
});

app.post('/v1/bocha/search', requireAuth, async (req, res) => {
  if (!BOCHA_API_KEY) {
    return res.status(503).json({ error: 'Service unavailable - BOCHA_API_KEY not configured' });
  }

  try {
    const upstream = await fetch('https://api.bochaai.com/v1/web-search', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${BOCHA_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(req.body),
    });

    const data = await upstream.json();
    res.status(upstream.status).json(data);
  } catch (err) {
    res.status(502).json({ error: 'upstream error', detail: err.message });
  }
});

// SSRF-safe fetch endpoint
const isPrivateIP = async (hostname) => {
  try {
    const addresses = await dns.resolve4(hostname);
    for (const addr of addresses) {
      const parts = addr.split('.').map(Number);
      // 127.0.0.0/8, 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, ::1, ::ffff:127.0.0.1
      if (
        parts[0] === 127 ||
        (parts[0] === 10) ||
        (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
        (parts[0] === 192 && parts[1] === 168)
      ) {
        return true;
      }
    }
  } catch (err) {
    // DNS resolution failed - allow attempt
  }
  return false;
};

app.post('/v1/fetch', requireAuth, async (req, res) => {
  const { url } = req.body;
  if (!url || typeof url !== 'string') {
    return res.status(400).json({ error: 'Missing or invalid url parameter' });
  }

  try {
    const parsedUrl = new URL(url);

    // Only allow http/https
    if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
      return res.status(400).json({ error: 'Only http/https schemes allowed' });
    }

    // SSRF check
    if (await isPrivateIP(parsedUrl.hostname)) {
      return res.status(400).json({ error: 'Access to private networks is not allowed' });
    }

    const upstream = await fetch(url, {
      method: 'GET',
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; ReadingApp/1.0)',
      },
      timeout: 15000,
    });

    let text = await upstream.text();
    const MAX_LENGTH = 500000; // ~500KB
    if (text.length > MAX_LENGTH) {
      text = text.substring(0, MAX_LENGTH);
    }

    res.json({ content: text, url: url, length: text.length });
  } catch (err) {
    res.status(502).json({ error: 'fetch failed', detail: err.message });
  }
});

app.listen(PORT, () => {
  console.log(`Proxy server listening on port ${PORT}`);
  console.log(`Available routes: /v1/embeddings, /v1/rerank, /v1/tavily/*, /v1/bocha/search, /v1/fetch`);
});
