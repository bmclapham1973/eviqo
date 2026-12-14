/**
 * Tests for credential redaction and command-field checks in the client.
 */

import { EventEmitter } from 'events';
import { EviqoWebsocketConnection } from '../src/client';
import { logger, LogLevel } from '../src/utils/logger';

/** Minimal stand-in for the `ws` WebSocket used by the client. */
class FakeSocket extends EventEmitter {
  sent: Buffer[] = [];
  readyState = 1; // OPEN
  send(data: Buffer): void {
    this.sent.push(data);
  }
}

function makeClient(): { client: EviqoWebsocketConnection; ws: FakeSocket } {
  const client = new EviqoWebsocketConnection('wss://example.invalid', null, 'a', 'b');
  const ws = new FakeSocket();
  (client as unknown as { ws: FakeSocket }).ws = ws;
  return { client, ws };
}

describe('debug logging of outbound messages', () => {
  let debugSpy: jest.SpyInstance;

  beforeEach(() => {
    logger.setLevel(LogLevel.DEBUG);
    debugSpy = jest.spyOn(console, 'debug').mockImplementation(() => undefined);
  });

  afterEach(() => {
    debugSpy.mockRestore();
    logger.setLevel(LogLevel.INFO);
  });

  const logged = (): string => debugSpy.mock.calls.map((c) => String(c[0])).join('\n');

  it('logs the payload of an ordinary message', async () => {
    const { client, ws } = makeClient();
    await client.sendMessage('hello', 0, 0x49, 1, undefined, 'TEST');
    expect(ws.sent).toHaveLength(1);
    expect(logged()).toContain(Buffer.from('hello').toString('hex'));
  });

  it('never logs the payload of a redacted message, but still sends it', async () => {
    const { client, ws } = makeClient();
    const secret = { email: 'x@example.invalid', hash: 'SECRET-HASH-VALUE' };
    await client.sendMessage(secret, 0, 2, 0, 3, 'LOGIN', false, true);

    expect(ws.sent).toHaveLength(1);
    expect(ws.sent[0].toString('utf8')).toContain('SECRET-HASH-VALUE');

    const out = logged();
    expect(out).toContain('[redacted]');
    expect(out).not.toContain(Buffer.from('SECRET-HASH-VALUE').toString('hex'));
    expect(out).not.toContain('SECRET-HASH-VALUE');
  });
});

describe('sendCommand field checks', () => {
  it('sends a normal command', async () => {
    const { client, ws } = makeClient();
    await client.sendCommand('25175', '3', '32');
    expect(ws.sent).toHaveLength(1);
  });

  it.each([
    ['value', '25175', '3', '32\0' + '15\0' + '1'],
    ['pin', '25175', '3\0' + '15', '1'],
    ['deviceId', '25175\0' + 'vw', '3', '32'],
  ])('refuses a NUL inside the %s field and sends nothing', async (_field, id, pin, value) => {
    const { client, ws } = makeClient();
    await expect(client.sendCommand(id, pin, value)).rejects.toThrow(/NUL/);
    expect(ws.sent).toHaveLength(0);
  });
});
