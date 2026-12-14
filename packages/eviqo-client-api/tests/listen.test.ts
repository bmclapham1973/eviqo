/**
 * Tests for reply matching in EviqoWebsocketConnection.listen()
 *
 * The cloud pushes widget updates at any time (e.g. while a charger is
 * charging). Request/response exchanges must not mistake one for the reply.
 */

import { EventEmitter } from 'events';
import { EviqoWebsocketConnection } from '../src/client';
import {
  createBinaryMessage,
  createCommandMessage,
} from '../src/utils/protocol';

/** Minimal stand-in for the `ws` WebSocket used by the client. */
class FakeSocket extends EventEmitter {
  sent: Buffer[] = [];
  readyState = 1; // OPEN
  send(data: Buffer): void {
    this.sent.push(data);
  }
}

interface ClientInternals {
  ws: FakeSocket | null;
  devices: unknown[];
  widgetPinMap: Map<number, Map<string, unknown>>;
}

function makeClient(): { client: EviqoWebsocketConnection; ws: FakeSocket } {
  const client = new EviqoWebsocketConnection('wss://example.invalid', null, 'a', 'b');
  const ws = new FakeSocket();
  (client as unknown as ClientInternals).ws = ws;
  return { client, ws };
}

/** A live widget update: header 00 14 00 xx, payload deviceId\0vw\0pin\0value */
function widgetUpdate(deviceId: string, pin: string, value: string): Buffer {
  return createCommandMessage(deviceId, pin, value, 0x00);
}

/** A normal JSON reply. */
function jsonReply(body: Record<string, unknown>): Buffer {
  return createBinaryMessage(body, 0x01, 0x1b, 0x00, 0x00);
}

describe('listen() reply matching', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('by default resolves with the first message, even a widget update', async () => {
    const { client, ws } = makeClient();
    const pending = client.listen(5);
    ws.emit('message', widgetUpdate('25267', '2', '11.28'));
    const result = await pending;
    expect(result.header?.payloadType).toBe('widget_update');
  });

  it('with skipWidgetUpdates, skips updates and resolves with the real reply', async () => {
    const { client, ws } = makeClient();
    const pending = client.listen(5, true);
    ws.emit('message', widgetUpdate('25267', '2', '11.28'));
    ws.emit('message', widgetUpdate('25267', '4', '47'));
    ws.emit('message', jsonReply({ docs: [] }));
    const result = await pending;
    expect(result.header?.payloadType).toBe('json');
    expect(result.payload).toEqual({ docs: [] });
  });

  it('still dispatches skipped widget updates as widgetUpdate events', async () => {
    const { client, ws } = makeClient();
    const internals = client as unknown as ClientInternals;
    const stream = { id: 1, name: 'Power', pin: 2 };
    internals.devices = [{ deviceId: 25267 }];
    internals.widgetPinMap.set(0, new Map([['2', stream]]));

    const updates: Array<{ deviceId: string; widgetValue: string }> = [];
    client.on('widgetUpdate', (u) => updates.push(u));

    const pending = client.listen(5, true);
    ws.emit('message', widgetUpdate('25267', '2', '11.28'));
    ws.emit('message', jsonReply({ ok: true }));
    await pending;

    expect(updates).toHaveLength(1);
    expect(updates[0].deviceId).toBe('25267');
    expect(updates[0].widgetValue).toBe('11.28');
  });

  it('with skipWidgetUpdates, times out with a null result if only updates arrive', async () => {
    jest.useFakeTimers();
    const { client, ws } = makeClient();
    const pending = client.listen(2, true);
    ws.emit('message', widgetUpdate('25267', '2', '11.28'));
    await jest.advanceTimersByTimeAsync(2000);
    const result = await pending;
    expect(result.header).toBeNull();
    expect(result.payload).toBeNull();
  });

  it('removes its message listener and timer once it resolves', async () => {
    jest.useFakeTimers();
    const { client, ws } = makeClient();
    const pending = client.listen(30, true);
    expect(ws.listenerCount('message')).toBe(1);
    ws.emit('message', jsonReply({ ok: true }));
    await pending;
    expect(ws.listenerCount('message')).toBe(0);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('keeps one listener attached while skipping updates (no gap)', async () => {
    const { client, ws } = makeClient();
    const pending = client.listen(5, true);
    ws.emit('message', widgetUpdate('25267', '2', '11.28'));
    expect(ws.listenerCount('message')).toBe(1);
    ws.emit('message', jsonReply({ ok: true }));
    await pending;
    expect(ws.listenerCount('message')).toBe(0);
  });
});

describe('queryDevices() with a live update arriving mid-request', () => {
  it('parses the device list instead of failing on the pushed update', async () => {
    const { client, ws } = makeClient();
    // Reproduces the real failure: charger pushes "Power = 11.28" right
    // after DEVICE QUERY is sent, before the actual reply.
    ws.send = (data: Buffer): void => {
      ws.sent.push(data);
      setImmediate(() => {
        ws.emit('message', widgetUpdate('25267', '2', '11.28'));
        ws.emit(
          'message',
          jsonReply({
            docs: [[0, { name: 'NORTHEVCHG', deviceId: 25267 }]],
          })
        );
      });
    };

    await client.queryDevices();

    expect(client.getDevices()).toHaveLength(1);
    expect(client.getDevices()[0].name).toBe('NORTHEVCHG');
  });
});

describe('devicePage snapshots from unsolicited page replies', () => {
  const page = {
    id: 25267,
    name: 'NORTHEVCHG',
    dashboard: { widgets: [] },
  };

  it('emits devicePage when a page reply arrives while listening normally', async () => {
    const { client, ws } = makeClient();
    const seen: unknown[] = [];
    client.on('devicePage', (p) => seen.push(p));

    const done = client.listen(1);
    ws.emit('message', jsonReply(page));
    await done;

    expect(seen).toHaveLength(1);
    expect((seen[0] as { id: number }).id).toBe(25267);
  });

  it('does not emit devicePage for a startup request (caller consumes the reply)', async () => {
    const { client, ws } = makeClient();
    const seen: unknown[] = [];
    client.on('devicePage', (p) => seen.push(p));

    const done = client.listen(1, true);
    ws.emit('message', jsonReply(page));
    const result = await done;

    expect(seen).toHaveLength(0);
    expect((result.payload as { id: number }).id).toBe(25267);
  });

  it('does not emit devicePage for widget updates or other replies', async () => {
    const { client, ws } = makeClient();
    const seen: unknown[] = [];
    client.on('devicePage', (p) => seen.push(p));

    let done = client.listen(1);
    ws.emit('message', widgetUpdate('25267', '2', '11.28'));
    await done;

    done = client.listen(1);
    ws.emit('message', jsonReply({ docs: [] }));
    await done;

    expect(seen).toHaveLength(0);
  });

  it('requestDevicePage() sends a DEVICE PAGE request for the given device', async () => {
    const { client, ws } = makeClient();
    await client.requestDevicePage(25175);
    expect(ws.sent).toHaveLength(1);
    expect(ws.sent[0].toString('utf8')).toContain('"deviceId":"25175"');
  });
});
