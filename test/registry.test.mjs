import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checksum, createRegistry } from '../registry.mjs';

test('Compellio registration, recovery, checksum and deployment evidence', async (t) => {
  const data = { type: 'UniversityDiploma', id: 'opaque', schemaVersion: 1, digest: 'a'.repeat(64) };
  const digest = checksum(data);
  const contract = '0x' + 'b'.repeat(40);
  const reference = { id: 'urn:tar:eip155.31337:' + contract, version: 1 };
  const record = { ...reference, data, checksum: digest };
  let chain = '0x7a69',
    proof = digest;
  const transactionHash = '0x' + 'c'.repeat(64);
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith('/TAR')) {
      assert.equal(
        options.body,
        JSON.stringify({ digest: data.digest, id: data.id, schemaVersion: 1, type: data.type }),
      );
      return Response.json(record, { status: 201 });
    }
    if (url.endsWith('/find')) return Response.json([record]);
    if (url.includes('/version/')) return Response.json(record);
    const { method, params } = JSON.parse(options.body);
    if (method === 'eth_call') assert.ok(params[0].data.endsWith('0'.repeat(64)));
    return Response.json({
      result: {
        eth_chainId: chain,
        eth_call: '0x' + proof,
        eth_getLogs: [{ transactionHash, blockNumber: '0x10' }],
        eth_getTransactionReceipt: { contractAddress: contract, status: '0x1', blockNumber: '0x10' },
      }[method],
    });
  });
  const registry = createRegistry(null, 'compellio');
  assert.deepEqual(await registry.register(data), reference);
  assert.deepEqual(await registry.recover(data), reference);
  assert.equal(await registry.proof(reference), digest);
  assert.deepEqual(await registry.transaction(reference), { transactionHash, blockNumber: '16' });
  chain = '0x1';
  await assert.rejects(registry.proof(reference), /wrong chain/);
  chain = '0x7a69';
  proof = 'd'.repeat(64);
  await assert.rejects(registry.proof(reference), /disagree/);
  await assert.rejects(registry.proof({ ...reference, version: 0 }), /Invalid/);
});
