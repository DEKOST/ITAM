const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const sharp = require('sharp');

test('isolated API smoke covers mounted read and write workflows', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'itam-api-smoke-'));
  const port = 35000 + Math.floor(Math.random() * 10000);
  const server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      ITAM_DB_PATH: path.join(tempDir, 'test.db'),
      JWT_SECRET: 'isolated-api-smoke-secret',
      PORT: String(port),
      HTTPS_PORT: String(port + 1),
      NODE_ENV: 'test'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let startupOutput = '';
  server.stdout.on('data', chunk => { startupOutput += chunk.toString(); });
  server.stderr.on('data', chunk => { startupOutput += chunk.toString(); });
  const base = `http://127.0.0.1:${port}`;
  const created = [];
  let adminToken;
  const exit = new Promise(resolve => server.once('exit', resolve));

  async function request(endpoint, { token, method = 'GET', body, expected = 200 } = {}) {
    const response = await fetch(`${base}${endpoint}`, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {})
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    });
    assert.equal(response.status, expected, `${method} ${endpoint}`);
    return response;
  }

  async function json(endpoint, options) {
    const response = await request(endpoint, options);
    return response.status === 204 ? null : response.json();
  }

  try {
    let ready = false;
    for (let attempt = 0; attempt < 120; attempt++) {
      if (server.exitCode !== null) throw new Error(`Server exited with code ${server.exitCode}`);
      try {
        const response = await fetch(`${base}/api/auth/me`);
        if (response.status === 401) {
          ready = true;
          break;
        }
      } catch {}
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(ready, `Server did not become ready. ${startupOutput}`);
    const healthResponse = await fetch(`${base}/api/health`);
    assert.equal(healthResponse.status, 200);
    const health = await healthResponse.json();
    assert.equal(health.status, 'ok');
    await request('/api/stats', { expected: 401 });

    const adminLogin = await json('/api/auth/login', {
      method: 'POST', body: { username: 'admin', password: 'admin123' }
    });
    adminToken = adminLogin.token;
    assert.ok(adminToken);
    const adminMe = await json('/api/auth/me', { token: adminToken });
    assert.equal(adminMe.role, 'admin');

    const regular = await json('/api/auth/users', {
      token: adminToken, method: 'POST', expected: 201,
      body: { username: `user_${Date.now()}`, password: 'smoke123', role: 'user' }
    });
    const userLogin = await json('/api/auth/login', {
      method: 'POST', body: { username: regular.username, password: 'smoke123' }
    });
    const user = userLogin.token;
    assert.ok(user);
    await request('/api/categories', { token: user, method: 'POST', body: { name: 'blocked' }, expected: 403 });
    await json('/api/equipment', { token: user });
    await json('/api/users', { token: user });
    await json('/api/rooms', { token: user });
    await json('/api/subdivisions', { token: user });
    await json('/api/types', { token: user });
    await json('/api/maintenance-types', { token: user });
    await json('/api/accessories/types', { token: user });
    await request('/api/backups', { token: user, expected: 403 });
    await request('/api/import/template/users', { token: user, expected: 403 });
    await request('/api/certificates/generate-self-signed', {
      token: user, method: 'POST', body: { domain: 'invalid.test' }, expected: 403
    });

    for (const endpoint of ['/api/equipment', '/api/categories', '/api/users', '/api/rooms', '/api/subdivisions', '/api/types', '/api/maintenance-types', '/api/accessories/types', '/api/relations/relation-types', '/api/relations/available-equipment', '/api/photos/primary', '/api/certificates', '/api/backups', '/api/auth/users', '/api/auth/logs', '/api/import/template/users', '/api/import/template/equipment']) {
      const response = await request(endpoint, { token: adminToken });
      if (!endpoint.startsWith('/api/import/')) {
        const data = await response.json();
        assert.ok(Array.isArray(data) || (data && typeof data === 'object'), endpoint);
      }
      if (endpoint.startsWith('/api/import/')) {
        assert.match(response.headers.get('content-type'), /spreadsheetml/);
      } else {
        assert.ok(response.headers.get('content-type').includes('application/json'), endpoint);
      }
    }
    const stats = await json('/api/stats', { token: user });
    assert.equal(typeof stats.total.equipment, 'number');

    const suffix = `smoke-${Date.now()}`;
    const category = await json('/api/categories', { token: adminToken, method: 'POST', expected: 201, body: { name: suffix } });
    created.push({ path: `/api/categories/${category.id}` });
    const type = await json('/api/types', { token: adminToken, method: 'POST', expected: 201, body: { name: suffix, category_id: category.id } });
    created.push({ path: `/api/types/${type.id}` });
    const subdivision = await json('/api/subdivisions', { token: adminToken, method: 'POST', expected: 201, body: { name: suffix } });
    created.push({ path: `/api/subdivisions/${subdivision.id}` });
    const employee = await json('/api/users', { token: adminToken, method: 'POST', expected: 201, body: { first_name: 'Smoke', last_name: suffix } });
    created.push({ path: `/api/users/${employee.id}` });
    const room = await json('/api/rooms', { token: adminToken, method: 'POST', expected: 201, body: { name: suffix } });
    created.push({ path: `/api/rooms/${room.id}` });
    const equipment = await json('/api/equipment', {
      token: adminToken, method: 'POST', expected: 201,
      body: { name: suffix, type_id: type.id, status: 'in_use', user_id: employee.id, room_id: room.id }
    });
    created.push({ path: `/api/equipment/${equipment.id}` });

    assert.equal((await json(`/api/equipment/qr/${equipment.qr_code}`, { token: user })).id, equipment.id);
    assert.equal((await json(`/api/equipment/${equipment.id}`, { token: user })).id, equipment.id);
    assert.ok((await json(`/api/equipment?search=${suffix}`, { token: user })).some(item => item.id === equipment.id));
    assert.ok((await json(`/api/equipment/${equipment.id}/history`, { token: user })).length >= 1);
    assert.ok(Array.isArray((await json(`/api/equipment/${equipment.id}/relations`, { token: user })).children));
    const updated = await json(`/api/equipment/${equipment.id}`, { token: adminToken, method: 'PUT', body: { notes: 'partial update' } });
    assert.equal(updated.notes, 'partial update');
    assert.equal(updated.name, equipment.name);
    assert.equal(updated.type_id, equipment.type_id);
    assert.equal((await json(`/api/equipment/${equipment.id}/name`, { token: adminToken, method: 'PATCH', body: { name: `${suffix}-renamed` } })).name, `${suffix}-renamed`);
    assert.equal((await json(`/api/equipment/${equipment.id}/status`, { token: adminToken, method: 'PATCH', body: { status: 'in_reserve' } })).status, 'in_reserve');
    assert.equal((await json(`/api/equipment/${equipment.id}/move`, { token: adminToken, method: 'PATCH', body: { user_id: null, room_id: null } })).room_id, null);
    assert.equal(typeof (await json('/api/equipment/stats/summary', { token: user })).total, 'number');
    const duplicate = await json(`/api/equipment/${equipment.id}/duplicate`, { token: adminToken, method: 'POST', expected: 201 });
    created.push({ path: `/api/equipment/${duplicate.id}` });
    assert.equal((await json(`/api/equipment/qr/${duplicate.qr_code}`, { token: user })).id, duplicate.id);

    const maintenanceType = await json('/api/maintenance-types', {
      token: adminToken, method: 'POST', expected: 201,
      body: { name: suffix, interval_days: 30, category_ids: [category.id] }
    });
    created.push({ path: `/api/maintenance-types/${maintenanceType.id}` });
    const maintenance = await json(`/api/equipment/${equipment.id}/maintenance`, {
      token: adminToken, method: 'POST', expected: 201,
      body: { maintenance_type_id: maintenanceType.id, date: '2026-01-02', description: suffix }
    });
    assert.equal(maintenance.next_maintenance_date, '2026-02-01');
    assert.equal((await json(`/api/equipment/${equipment.id}/maintenance/last/${maintenanceType.id}`, { token: user })).id, maintenance.id);
    assert.ok((await json(`/api/equipment/${equipment.id}/next-maintenance`, { token: user })).some(item => item.maintenance_type_id === maintenanceType.id));
    assert.ok((await json(`/api/equipment/${equipment.id}/maintenance`, { token: user })).length);
    assert.equal((await json(`/api/maintenance-types/${maintenanceType.id}`, { token: user })).id, maintenanceType.id);

    const relation = await json('/api/relations', {
      token: adminToken, method: 'POST', expected: 201,
      body: { parent_id: equipment.id, child_id: duplicate.id, relation_type: 'component' }
    });
    const linked = await json(`/api/equipment/${equipment.id}/relations`, { token: user });
    assert.ok(linked.children.some(item => item.relation_id === relation.id));
    await json(`/api/relations/${relation.id}`, { token: adminToken, method: 'DELETE' });
    assert.equal((await json(`/api/equipment/${equipment.id}/relations`, { token: user })).children.length, 0);

    const accessoryType = await json('/api/accessories/types', { token: adminToken, method: 'POST', expected: 201, body: { name: suffix } });
    created.push({ path: `/api/accessories/types/${accessoryType.id}` });
    const accessory = await json(`/api/accessories/${equipment.id}/accessories`, {
      token: adminToken, method: 'POST', expected: 201,
      body: { accessory_type_id: accessoryType.id, quantity: 2 }
    });
    const accessories = await json(`/api/accessories/${equipment.id}/accessories`, { token: user });
    assert.ok(accessories.some(item => item.id === accessory.id));
    await json(`/api/accessories/${equipment.id}/accessories/${accessory.id}`, { token: adminToken, method: 'DELETE' });
    assert.equal((await json(`/api/accessories/${equipment.id}/accessories`, { token: user })).length, 0);

    assert.deepEqual(await json(`/api/equipment/${equipment.id}/photos`, { token: user }), []);
    const primaryPhotosResponse = await request('/api/photos/primary', { token: user });
    assert.equal(primaryPhotosResponse.headers.get('cache-control'), 'no-store');
    const equipmentPhotosResponse = await request(`/api/equipment/${equipment.id}/photos`, { token: user });
    assert.equal(equipmentPhotosResponse.headers.get('cache-control'), 'no-store');
    const imageBuffer = await sharp({
      create: { width: 3000, height: 4000, channels: 3, background: { r: 24, g: 96, b: 160 } }
    }).jpeg().toBuffer();
    const form = new FormData();
    form.append('photo', new Blob([imageBuffer], { type: 'image/jpeg' }), 'large-test.jpg');
    const uploadResponse = await fetch(`${base}/api/equipment/${equipment.id}/photos`, {
      method: 'POST', headers: { authorization: `Bearer ${adminToken}` }, body: form
    });
    assert.equal(uploadResponse.status, 201);
    assert.match(uploadResponse.headers.get('content-type'), /application\/json/);
    const uploadedPhoto = await uploadResponse.json();
    assert.equal(uploadedPhoto.mime_type, 'image/jpeg');
    assert.match(uploadedPhoto.file_path, /\.jpg$/);
    assert.match(uploadedPhoto.thumbnail_path, /\.jpg$/);
    assert.ok(fs.existsSync(path.join(__dirname, '..', uploadedPhoto.file_path)));
    assert.ok(fs.existsSync(path.join(__dirname, '..', uploadedPhoto.thumbnail_path)));
    const dimensions = await sharp(path.join(__dirname, '..', uploadedPhoto.file_path)).metadata();
    assert.ok(Math.max(dimensions.width, dimensions.height) <= 2048);
    created.push({ path: `/api/equipment/${equipment.id}/photos/${uploadedPhoto.id}` });
    const secondForm = new FormData();
    secondForm.append('photo', new Blob([imageBuffer], { type: 'image/jpeg' }), 'second-test.jpg');
    const secondUploadResponse = await fetch(`${base}/api/equipment/${equipment.id}/photos`, {
      method: 'POST', headers: { authorization: `Bearer ${adminToken}` }, body: secondForm
    });
    assert.equal(secondUploadResponse.status, 201);
    const secondPhoto = await secondUploadResponse.json();
    assert.equal(secondPhoto.is_primary, 0);
    const photosBeforeDelete = await json(`/api/equipment/${equipment.id}/photos`, { token: user });
    assert.deepEqual(photosBeforeDelete.map(photo => photo.id), [uploadedPhoto.id, secondPhoto.id]);
    assert.equal(photosBeforeDelete[0].is_primary, 1);

    const deletePrimaryResponse = await request(`/api/equipment/${equipment.id}/photos/${uploadedPhoto.id}`, {
      token: adminToken, method: 'DELETE'
    });
    const deletePrimary = await deletePrimaryResponse.json();
    assert.deepEqual(deletePrimary, { success: true, primary_photo_id: secondPhoto.id });
    const photosAfterPrimaryDelete = await json(`/api/equipment/${equipment.id}/photos`, { token: user });
    assert.equal(photosAfterPrimaryDelete.length, 1);
    assert.equal(photosAfterPrimaryDelete[0].id, secondPhoto.id);
    assert.equal(photosAfterPrimaryDelete[0].is_primary, 1);

    const deleteLastResponse = await request(`/api/equipment/${equipment.id}/photos/${secondPhoto.id}`, {
      token: adminToken, method: 'DELETE'
    });
    assert.deepEqual(await deleteLastResponse.json(), { success: true, primary_photo_id: null });
    assert.deepEqual(await json(`/api/equipment/${equipment.id}/photos`, { token: user }), []);

    const invalidForm = new FormData();
    invalidForm.append('photo', new Blob([Buffer.from('not-an-image')], { type: 'image/heic' }), 'broken.heic');
    const invalidUpload = await fetch(`${base}/api/equipment/${equipment.id}/photos`, {
      method: 'POST', headers: { authorization: `Bearer ${adminToken}` }, body: invalidForm
    });
    assert.equal(invalidUpload.status, 400);
    assert.match(invalidUpload.headers.get('content-type'), /application\/json/);
    assert.ok((await invalidUpload.json()).error);
    const oversizedForm = new FormData();
    oversizedForm.append('photo', new Blob([Buffer.alloc(10 * 1024 * 1024 + 1)], { type: 'image/jpeg' }), 'oversized.jpg');
    const oversizedUpload = await fetch(`${base}/api/equipment/${equipment.id}/photos`, {
      method: 'POST', headers: { authorization: `Bearer ${adminToken}` }, body: oversizedForm
    });
    assert.equal(oversizedUpload.status, 400);
    assert.match(oversizedUpload.headers.get('content-type'), /application\/json/);
    assert.match((await oversizedUpload.json()).error, /10 MB/);
    const missingApi = await fetch(`${base}/api/does-not-exist`, {
      headers: { authorization: `Bearer ${adminToken}` }
    });
    assert.equal(missingApi.status, 404);
    assert.match(missingApi.headers.get('content-type'), /application\/json/);
    assert.ok((await missingApi.json()).error);
    await request(`/api/import/users`, { token: adminToken, method: 'POST', expected: 400 });
    await request(`/api/import/equipment`, { token: adminToken, method: 'POST', expected: 400 });
    await request(`/api/equipment/${equipment.id}/maintenance`, {
      token: adminToken, method: 'POST', body: { maintenance_type_id: maintenanceType.id, date: '2026-01-01' }, expected: 201
    });
    await request(`/api/equipment/00000000-0000-4000-8000-000000000000`, { token: user, expected: 404 });
    await request(`/api/maintenance-types/00000000-0000-4000-8000-000000000000`, {
      token: adminToken, method: 'PUT', body: { name: 'missing' }, expected: 404
    });
    await request(`/api/certificates/00000000-0000-4000-8000-000000000000/deactivate`, {
      token: adminToken, method: 'POST', expected: 404
    });

    const logout = await json('/api/auth/logout', { token: user, method: 'POST' });
    assert.equal(logout.success, true);
    await request('/api/auth/me', { token: user, expected: 401 });
  } finally {
    for (const item of created.reverse()) {
      try {
        await request(item.path, { token: adminToken, method: 'DELETE' });
      } catch {}
    }
    server.kill();
    if (server.exitCode === null) await exit;
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
