import { encodeTaskCatalogCandidate, verifyTaskCatalogCandidates } from './catalog-candidate';
const realCrypto = globalThis.crypto;

const targets = [{ key: 'power', valueType: 'boolean' as const }, { key: 'level', valueType: 'uint' as const }];
// Independent raw CBOR heads: array3, text23 domain, uint4, array2 of [text5,uint].
const hex = '8377626c696e6b65722e7461736b2d746172676574732e763104828265706f7765720082656c6576656c02';
const fingerprint = '-S_f-8IYVMhifqUbTFYqaaix9J54G2UxQaRoYVcbNJc';
const metadata = { capacity: 4, total: 2, fingerprint };
afterEach(() => vi.unstubAllGlobals());
describe('SDK task-targets v1 candidate witness', () => {
  it('matches SDK canonical layout and independent SHA256 golden with real WebCrypto', async () => {
    vi.stubGlobal('crypto', realCrypto);
    expect(Array.from(encodeTaskCatalogCandidate(4, targets), b => b.toString(16).padStart(2, '0')).join('')).toBe(hex);
    const bytes = Uint8Array.from(hex.match(/../g)!, h => parseInt(h, 16));
    expect(Array.from(new Uint8Array(await realCrypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join(''))
      .toBe('f92fdffbc21854c8627ea51b4c562a69a8b1f49e781b653141a46861571b3497');
    expect(await verifyTaskCatalogCandidates([targets], metadata)).toEqual(targets);
    for (const variant of [[...targets].reverse(), [targets[0], { ...targets[1], valueType: 'int' }]])
      expect(await verifyTaskCatalogCandidates([variant], metadata)).toBeUndefined();
    expect(await verifyTaskCatalogCandidates([targets], { ...metadata, capacity: 5 })).toBeUndefined();
  });
  it('refuses malformed, oversized, duplicate and non-UTF8 targets without invoking crypto', async () => {
    const digest = vi.fn(); vi.stubGlobal('crypto', { subtle: { digest } });
    for (const candidate of [null, Array(33).fill(targets[0]), [targets[0], targets[0]],
      [targets[0], { key: '\ud800', valueType: 'uint' }], [targets[0], { key: 'é'.repeat(33), valueType: 'uint' }],
      [targets[0], { key: 'a\0b', valueType: 'uint' }], [targets[0], { key: 'a', valueType: 2 }],
      [targets[0], { ...targets[1], fingerprint }]])
      expect(await verifyTaskCatalogCandidates([candidate], metadata)).toBeUndefined();
    expect(await verifyTaskCatalogCandidates(Array(65).fill(targets), metadata)).toBeUndefined();
    expect(digest).not.toHaveBeenCalled();
  });
  it('copies before asynchronous hashing and treats absent/failed crypto as a miss', async () => {
    vi.stubGlobal('crypto', realCrypto);
    const mutable = targets.map(t => ({ ...t }));
    const work = verifyTaskCatalogCandidates([mutable], metadata); mutable[0].key = 'changed';
    expect(await work).toEqual(targets);
    vi.stubGlobal('crypto', undefined);
    expect(await verifyTaskCatalogCandidates([targets], metadata)).toBeUndefined();
    vi.stubGlobal('crypto', { subtle: { digest: () => Promise.reject(Error('unavailable')) } });
    expect(await verifyTaskCatalogCandidates([targets], metadata)).toBeUndefined();
  });
});
