import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { Readable } from 'node:stream';
import test from 'node:test';

process.env.NODE_ENV = 'test';
process.env.DB_ENGINE = 'sqlite';
process.env.DB_PATH = ':memory:';
process.env.MONIEPOINT_WEBHOOK_SECRET = 'synthetic-test-secret';
process.env.MONIEPOINT_BUSINESS_ID = '42';

const { migrate, all, closeDatabase } = await import('../src/db.js');
const { handleMoniepointWebhook } = await import('../src/routes/moniepoint-webhook.js');

test('Moniepoint authenticates raw bytes and saves one minimal row per delivery', async () => {
  await migrate();
  try {
    const id = 'test-event';
    const timestamp = '1796385600000';
    const payload = Buffer.from(JSON.stringify({
      eventType: 'V1_TRANSFER_TRANSACTION',
      data: { businessId: 42, amount: 100000, transactionReference: 'test-transfer',
        transactionStatus: 'COMPLETED', metaData: 'Private customer data é' },
    }));
    const signature = createHmac('sha256', process.env.MONIEPOINT_WEBHOOK_SECRET)
      .update(`${id}__${timestamp}__`).update(payload).digest('base64');
    function deliver(raw) {
      const req = Readable.from([...raw].map(byte => Buffer.from([byte])));
      req.headers = {
        'moniepoint-webhook-id': id,
        'moniepoint-webhook-timestamp': timestamp,
        'moniepoint-webhook-signature': signature,
      };
      return handleMoniepointWebhook(req, { json: (status, body) => ({ status, body }) });
    }

    await assert.rejects(deliver(payload), { status: 503 });
    process.env.MONIEPOINT_CAPTURE_ENABLED = 'true';
    await assert.rejects(deliver(Buffer.concat([payload, Buffer.from(' ')])), { status: 401 });
    assert.equal((await deliver(payload)).body.replayed, false);
    assert.equal((await deliver(payload)).body.replayed, true);
    const rows = await all("SELECT payload_json, processed FROM webhook_events WHERE provider = 'moniepoint'");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].processed, 0);
    assert.equal(JSON.parse(rows[0].payload_json).amountKobo, 100000);
    assert.equal(rows[0].payload_json.includes('Private customer data'), false);
  } finally {
    await closeDatabase();
  }
});
