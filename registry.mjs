import { createHash } from 'node:crypto';
import { Interface } from 'ethers';

// Compellio anchors the exact JSON bytes it receives. Use the same serialization for registration and verification.
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    return (
      '{' +
      Object.keys(value)
        .sort()
        .map((key) => JSON.stringify(key) + ':' + canonical(value[key]))
        .join(',') +
      '}'
    );
  }
  return JSON.stringify(value);
}

export function checksum(value) {
  return createHash('sha256').update(canonical(value)).digest('hex');
}

const abi = new Interface([
  'function getChecksum(uint256 version) view returns (bytes32)',
  'event Updated(uint256 indexed version, string checksum)',
]);
const tarId = /^urn:tar:eip155\.([1-9][0-9]*):(0x[0-9a-fA-F]{40})$/;
const normalize = (value) =>
  String(value ?? '')
    .replace(/^0x/i, '')
    .toLowerCase();

function validReference(id, version) {
  return typeof id === 'string' && tarId.test(id) && Number.isSafeInteger(version) && version > 0;
}

export function createRegistry(db, mode) {
  if (mode === 'local') {
    db.exec('CREATE TABLE IF NOT EXISTS demo_registry (id TEXT PRIMARY KEY, digest TEXT NOT NULL)');
    function checkAvailable() {
      if (process.env.DEMO_REGISTRY_DOWN === '1') throw new Error('Registry unavailable');
    }
    return {
      async register(payload) {
        checkAvailable();
        const id = 'demo:' + payload.id;
        db.prepare('INSERT OR IGNORE INTO demo_registry VALUES (?, ?)').run(id, checksum(payload));
        return { id, version: 1 };
      },
      async proof(ref) {
        checkAvailable();
        const row = db.prepare('SELECT digest FROM demo_registry WHERE id = ?').get(ref.id);
        if (!row || ref.version !== 1) throw new Error('Proof unavailable');
        return row.digest;
      },
    };
  }

  if (mode !== 'compellio') throw new Error('REGISTRY_MODE must be local or compellio.');
  const url = new URL(process.env.COMPELLIO_URL || 'http://127.0.0.1:6060');
  const base = new URL('/api/v1/TAR', url).href;
  const rpcUrl = process.env.CHAIN_RPC_URL || 'http://127.0.0.1:8545';

  async function rpc(method, params) {
    const response = await fetch(rpcUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error('RPC unavailable');
    const { result, error } = await response.json();
    if (error || result == null) throw new Error('RPC failed');
    return result;
  }

  return {
    async recover(payload) {
      const response = await fetch(base + '/find', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: payload.id }),
        signal: AbortSignal.timeout(8000),
      });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error('TAR lookup failed');
      const digest = checksum(payload);
      const records = (await response.json()).filter(
        (record) =>
          validReference(record.id, record.version) &&
          record.data?.id === payload.id &&
          checksum(record.data) === digest &&
          normalize(record.checksum) === digest,
      );
      if (records.length !== 1) return null;
      const { id, version } = records[0];
      return { id, version };
    },
    async register(payload) {
      const response = await fetch(base, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: canonical(payload),
        signal: AbortSignal.timeout(30000),
      });
      if (response.status !== 201) throw new Error('Registry did not confirm registration');
      const { id, version } = await response.json();
      if (!validReference(id, version)) throw new Error('Invalid TAR reference');
      return { id, version };
    },
    async transaction(ref) {
      if (!validReference(ref.id, ref.version) || ref.version !== 1)
        throw new Error('Invalid receipt reference');
      const [, chain, address] = tarId.exec(ref.id);
      if (BigInt(await rpc('eth_chainId', [])) !== BigInt(chain))
        throw new Error('RPC is on the wrong chain');
      const logs = await rpc('eth_getLogs', [
        {
          address,
          fromBlock: '0x0',
          toBlock: 'latest',
          topics: [abi.getEvent('Updated').topicHash, '0x' + '0'.repeat(64)],
        },
      ]);
      const event = logs.find((log) => !log.removed);
      if (!event) throw new Error('TAR deployment event is unavailable');
      const receipt = await rpc('eth_getTransactionReceipt', [event.transactionHash]);
      if (
        receipt.contractAddress?.toLowerCase() !== address.toLowerCase() ||
        receipt.status !== '0x1' ||
        receipt.blockNumber !== event.blockNumber
      ) {
        throw new Error('TAR deployment receipt does not match the event');
      }
      return {
        transactionHash: event.transactionHash,
        blockNumber: BigInt(event.blockNumber).toString(),
      };
    },
    async proof(ref) {
      if (!validReference(ref.id, ref.version)) throw new Error('Invalid TAR reference');
      const [, chain, contract] = tarId.exec(ref.id);
      const response = await fetch(base + '/version/' + encodeURIComponent(ref.id + ':' + ref.version), {
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) throw new Error('TAR unavailable');
      const record = await response.json();
      const chainId = await rpc('eth_chainId', []);
      if (BigInt(chainId) !== BigInt(chain)) throw new Error('RPC is on the wrong chain');
      // The REST API numbers versions from 1; the contract stores them from 0.
      const data = abi.encodeFunctionData('getChecksum', [ref.version - 1]);
      const result = await rpc('eth_call', [{ to: contract, data }, 'latest']);
      const [value] = abi.decodeFunctionResult('getChecksum', result);
      const digest = normalize(value);
      if (
        !/^[a-f0-9]{64}$/.test(digest) ||
        /^0+$/.test(digest) ||
        record.id !== ref.id ||
        record.version !== ref.version ||
        normalize(record.checksum) !== digest
      ) {
        throw new Error('Registry and chain proof disagree');
      }
      return digest;
    },
  };
}
