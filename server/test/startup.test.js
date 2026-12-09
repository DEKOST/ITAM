const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

test('server starts and rejects user writes to admin-only endpoints', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'itam-server-test-'));
  const port = 35000 + Math.floor(Math.random() * 10000);
  const server = spawn(process.execPath, ['server.js'], {
    cwd: __dirname + '/..',
    env: {
      ...process.env,
      ITAM_DB_PATH: path.join(tempDir, 'test.db'),
      JWT_SECRET: 'test-secret',
      PORT: String(port),
      HTTPS_PORT: String(port + 1),
      NODE_ENV: 'test'
    },
    stdio: 'ignore'
  });

  try {
    let health;
    for (let attempt = 0; attempt < 120; attempt++) {
      if (server.exitCode !== null) throw new Error(`Server exited with code ${server.exitCode}`);
      try {
        health = await fetch(`http://127.0.0.1:${port}/api/auth/me`);
        break;
      } catch {
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }
    assert.ok(health, 'Server did not respond');

    const login = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'admin123' })
    });
    assert.equal(login.status, 200);
    const { token: adminToken } = await login.json();
    assert.ok(adminToken);

    const createUser = await fetch(`http://127.0.0.1:${port}/api/auth/users`, {
      method: 'POST',
      headers: { authorization: `Bearer ${adminToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'regular', password: 'user123', role: 'user' })
    });
    assert.equal(createUser.status, 201);

    const userLogin = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'regular', password: 'user123' })
    });
    assert.equal(userLogin.status, 200);
    const { token: userToken } = await userLogin.json();

    for (const [method, endpoint, body] of [
      ['POST', '/api/categories', { name: 'blocked' }],
      ['POST', '/api/import/template/users'],
      ['DELETE', '/api/relations/all']
    ]) {
      const response = await fetch(`http://127.0.0.1:${port}${endpoint}`, {
        method,
        headers: { authorization: `Bearer ${userToken}`, 'content-type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {})
      });
      assert.equal(response.status, 403, `${method} ${endpoint}`);
    }

    const userRead = await fetch(`http://127.0.0.1:${port}/api/equipment`, {
      headers: { authorization: `Bearer ${userToken}` }
    });
    assert.equal(userRead.status, 200);

    const importTemplate = await fetch(`http://127.0.0.1:${port}/api/import/template/users`, {
      headers: { authorization: `Bearer ${adminToken}` }
    });
    assert.equal(importTemplate.status, 200);
  } finally {
    server.kill();
    await new Promise(resolve => server.once('exit', resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
