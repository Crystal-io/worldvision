import { createHmac } from 'node:crypto';

/** device_hash = HMAC-SHA256(secret, deviceId). В логах и экспорте только он (ARCHITECTURE §4.6). */
export function deviceHash(secret: string, deviceId: string): string {
  return createHmac('sha256', secret).update(deviceId).digest('hex');
}
