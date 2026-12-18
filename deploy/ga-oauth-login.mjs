#!/usr/bin/env node
// Підключення сторінки «Трафік» до GA4 від імені власника GA (OAuth), без сервісного акаунта.
// Запускати на Mac (потрібен Node 18+):
//   node deploy/ga-oauth-login.mjs ~/Downloads/client_secret_XXX.json 570857268
// 1-й аргумент — JSON OAuth-клієнта типу «Desktop app» з Google Cloud,
// 2-й — числовий Property ID з GA. Відкриється браузер для входу в Google.
// Токен ніде не виводиться: скрипт передає його через stdin у
//   ssh agropan-vps /opt/shukayu/set-ga-oauth.sh <PROPERTY_ID>
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';

const SCOPE = 'https://www.googleapis.com/auth/analytics.readonly';
const SSH_HOST = process.env.SSH_HOST || 'agropan-vps';
const [clientFile, propertyId] = process.argv.slice(2);

const die = (msg) => {
  console.error(msg);
  process.exit(1);
};

if (!clientFile || !/^\d{5,15}$/.test(propertyId || '')) {
  die('Використання: node deploy/ga-oauth-login.mjs <client_secret.json> <PROPERTY_ID>');
}

let client;
try {
  const json = JSON.parse(readFileSync(clientFile, 'utf8'));
  client = json.installed || json.web;
} catch {
  die('Не вдалося прочитати JSON OAuth-клієнта');
}
if (!client?.client_id || !client?.client_secret) {
  die('Це не JSON OAuth-клієнта (очікується тип «Desktop app»)');
}

const b64url = (buf) => buf.toString('base64url');
const verifier = b64url(randomBytes(32));
const challenge = b64url(createHash('sha256').update(verifier).digest());
const state = b64url(randomBytes(16));

const server = createServer();
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const redirectUri = `http://127.0.0.1:${server.address().port}`;

const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
authUrl.search = new URLSearchParams({
  client_id: client.client_id,
  redirect_uri: redirectUri,
  response_type: 'code',
  scope: SCOPE,
  access_type: 'offline',
  prompt: 'consent',
  state,
  code_challenge: challenge,
  code_challenge_method: 'S256',
}).toString();

const code = await new Promise((resolve, reject) => {
  server.on('request', (req, res) => {
    const url = new URL(req.url, redirectUri);
    if (url.pathname !== '/') {
      res.writeHead(404).end();
      return;
    }
    const ok = url.searchParams.get('state') === state && url.searchParams.get('code');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(
      ok
        ? '<h2>Готово. Можна закрити вкладку і повернутися в термінал.</h2>'
        : '<h2>Вхід не вдався. Подивіться термінал.</h2>',
    );
    server.close();
    if (ok) resolve(url.searchParams.get('code'));
    else reject(new Error(url.searchParams.get('error') || 'invalid_state'));
  });
  console.log('Відкриваю браузер для входу в Google (акаунт, який має доступ до GA)...');
  console.log(`Якщо браузер не відкрився, відкрийте посилання вручну:\n${authUrl}\n`);
  spawn('open', [authUrl.toString()], { stdio: 'ignore' }).on('error', () => {});
}).catch((e) => die(`Помилка входу: ${e.message}`));

const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({
    code,
    client_id: client.client_id,
    client_secret: client.client_secret,
    redirect_uri: redirectUri,
    grant_type: 'authorization_code',
    code_verifier: verifier,
  }),
});
const tokens = await tokenRes.json();
if (!tokenRes.ok || !tokens.refresh_token) {
  die(`Google не видав refresh token: ${tokens.error_description || tokens.error || 'unknown'}`);
}

console.log('Перевіряю доступ до ресурсу GA...');
const check = await fetch(
  `https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}:runRealtimeReport`,
  {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${tokens.access_token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ metrics: [{ name: 'activeUsers' }] }),
  },
);
if (!check.ok) {
  const err = await check.json().catch(() => ({}));
  die(`GA відмовив: ${err?.error?.message || check.status}. На сервер нічого не передано.`);
}

console.log('Доступ є. Передаю токен на сервер...');
const payload = JSON.stringify({
  client_id: client.client_id,
  client_secret: client.client_secret,
  refresh_token: tokens.refresh_token,
});
const ssh = spawn('ssh', [SSH_HOST, '/opt/shukayu/set-ga-oauth.sh', propertyId], {
  stdio: ['pipe', 'inherit', 'inherit'],
});
ssh.stdin.end(payload);
ssh.on('exit', (status) => process.exit(status ?? 1));
