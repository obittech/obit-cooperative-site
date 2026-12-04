import { createHmac, timingSafeEqual } from 'node:crypto';
import { run } from '../db.js';
import { HttpError, readRawBody } from '../router.js';

const events = new Set([
  'V1_POS_PURCHASE_TRANSACTION',
  'V1_POS_COLLECTION_TRANSACTION',
  'V1_POS_TRANSFER_TRANSACTION',
  'V1_POS_CARD_TRANSFER_TRANSACTION',
  'V1_TRANSFER_TRANSACTION',
]);

function reference(value) {
  return typeof value === 'string' && /^[A-Za-z0-9|_:.\/-]{1,200}$/.test(value);
}

export function authenticateMoniepoint(raw, headers, secret) {
  const id = headers['moniepoint-webhook-id'];
  const timestamp = headers['moniepoint-webhook-timestamp'];
  const signature = headers['moniepoint-webhook-signature'];
  if (!reference(id) || typeof timestamp !== 'string' || !/^\d{13}$/.test(timestamp) ||
      typeof signature !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(signature)) return null;

  const expected = createHmac('sha256', secret).update(`${id}__${timestamp}__`).update(raw).digest();
  return timingSafeEqual(expected, Buffer.from(signature, 'base64')) ? id : null;
}

export async function handleMoniepointWebhook(req, res) {
  const secret = process.env.MONIEPOINT_WEBHOOK_SECRET;
  const businessId = process.env.MONIEPOINT_BUSINESS_ID;
  if (!secret || !/^[1-9]\d*$/.test(businessId ?? '') || process.env.MONIEPOINT_CAPTURE_ENABLED !== 'true') {
    throw new HttpError(503, 'Moniepoint capture is unavailable');
  }

  const raw = await readRawBody(req, { asBuffer: true });
  const id = authenticateMoniepoint(raw, req.headers, secret);
  if (!id) throw new HttpError(401, 'Signature verification failed');

  let event;
  try { event = JSON.parse(raw); } catch { throw new HttpError(400, 'Invalid JSON'); }
  if (!event || typeof event.eventType !== 'string') throw new HttpError(422, 'Invalid event type');
  if (!events.has(event.eventType)) return res.json(200, { ok: true, ignored: true });

  const data = event.data;
  if (!data || String(data.businessId) !== businessId) throw new HttpError(422, 'Business mismatch');
  if (!reference(data.transactionReference) || !Number.isSafeInteger(data.amount) || data.amount <= 0 ||
      typeof data.transactionStatus !== 'string' || !/^[A-Z_]{1,32}$/.test(data.transactionStatus) ||
      (data.currency != null && data.currency !== 'NGN')) {
    throw new HttpError(422, 'Invalid transaction details');
  }

  // Retain only the fields needed for matching. A notification is evidence
  // for reconciliation, so it never credits an order or issues a receipt.
  const captured = {
    eventType: event.eventType,
    transactionReference: data.transactionReference,
    merchantReference: reference(data.merchantReference) ? data.merchantReference : null,
    amountKobo: data.amount,
    currency: 'NGN',
    reportedStatus: data.transactionStatus,
  };
  const result = await run(
    'INSERT OR IGNORE INTO webhook_events (provider, event_id, payload_json, processed) VALUES (?, ?, ?, 0)',
    ['moniepoint', id, JSON.stringify(captured)],
  );
  return res.json(200, { ok: true, replayed: result.changes === 0, state: 'awaiting_reconciliation' });
}
