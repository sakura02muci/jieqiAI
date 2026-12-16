import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { Position, Game, decisionCode } from '../vendor/jieqi/standard/reference/src/index.js';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const engine = resolve(root, 'src/jep-ismcts.mjs');

test('JEP engine handshakes, searches through the arbiter, and returns a legal move', async () => {
  const child = spawn(process.execPath, [engine], { cwd: root, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const lines = createInterface({ input: child.stdout });
  const pending = [];
  const messages = [];
  lines.on('line', (line) => {
    const message = JSON.parse(line);
    messages.push(message);
    const waiter = pending.findIndex((item) => item.predicate(message));
    if (waiter >= 0) pending.splice(waiter, 1)[0].resolve(message);
  });
  const receive = (predicate, timeout = 5000) => {
    const existing = messages.findIndex(predicate);
    if (existing >= 0) return Promise.resolve(messages.splice(existing, 1)[0]);
    return new Promise((resolveMessage, reject) => {
      const timer = setTimeout(() => reject(new Error('engine message timed out')), timeout);
      pending.push({ predicate, resolve: (message) => { clearTimeout(timer); resolveMessage(message); } });
    });
  };
  const send = (message) => child.stdin.write(JSON.stringify(message) + '\n');
  try {
    send({ type: 'hello' });
    const hello = await receive((message) => message.type === 'hello');
    assert.equal(hello.protocol, 'jep');
    assert.ok(hello.views.includes('red'));

    send({ type: 'newgame', rules: 'jieqi' });
    const start = Position.start().toJPS();
    send({ type: 'position', view: 'red', start, moves: [] });
    send({ type: 'go', id: 'smoke', limits: { nodes: 32, time_ms: 2500 } });
    const reply = await receive((message) => message.type === 'move' || message.type === 'resign', 15000);
    assert.equal(reply.type, 'move');
    const referee = Game.fromMoves(Position.start(), []);
    assert.ok(referee.legalMoves().some((move) => decisionCode(move) === reply.move));
    assert.equal(reply.id, 'smoke');
    send({ type: 'quit' });
    await new Promise((resolveExit, reject) => {
      const timer = setTimeout(() => reject(new Error('engine did not exit')), 3000);
      child.once('exit', () => { clearTimeout(timer); resolveExit(); });
    });
  } catch (error) {
    child.kill();
    throw error;
  } finally {
    lines.close();
  }
});
