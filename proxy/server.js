'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');

const PROXY_TOKEN = process.env.PROXY_TOKEN;
const SILICONFLOW_API_KEY = process.env.SILICONFLOW_API_KEY;
const PORT = process.env.PORT || 3001;

if (!PROXY_TOKEN || !SILICONFLOW_API_KEY) {
  console.error('Missing required env vars: PROXY_TOKEN, SILICONFLOW_API_KEY');
  process.exit(1);
}

const app = express();
app.use(express.json());

const limiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
});
app.use(limiter);

app.post('/v1/embeddings', async (req, res) => {
  const auth = req.headers['authorization'];
  if (!auth || auth !== `Bearer ${PROXY_TOKEN}`) {
    return res.status(401).json({ error: 'Unauthorized' });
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

app.listen(PORT, () => {
  console.log(`Embedding proxy listening on port ${PORT}`);
});
