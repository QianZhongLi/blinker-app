import { taskDirectoryCandidates, taskEntryState, taskErrorText, taskOperationText } from './device-timer.models';
import { DeviceV2Manifest } from '../../../core/protocol/device-v2/types';

describe('task entry describes query eligibility, not cached permission or capacity', () => {
  it.each([
    ['initialize', '启用/同步任务授权'], ['read', '查询任务'], ['catalog', '读取任务能力'],
    ['create', '创建任务'], ['replace', '修改任务'], ['remove', '删除任务'],
    ['start', '开始倒计时'], ['enable', '修改任务启停状态'],
  ] as const)('describes %s in user-facing Chinese without changing its protocol operation', (operation, label) => {
    expect(taskOperationText(operation)).toBe(label);
  });
  it.each([
    [undefined, '尚未找到设备'],
    [{ config: { mode: 'bbp2', isPreview: true } }, '预览设备'],
    [{ config: { mode: 'bbp2', isShared: true } }, '所有者'],
    [{ config: { mode: 'bbp2', disabled: true } }, '设备已停用'],
    [{ config: { mode: 'json' } }, '未使用 BBP/2'],
    [{ config: { mode: 'bbp2' }, deviceType: 'ble' }, 'BLE 设备'],
    [{ config: { mode: 'bbp2' }, deviceType: 'edge-hub' }, '网关设备'],
    [{ config: { mode: 'bbp2' }, gatewayRouted: true }, '网关子设备'],
    [{ config: { mode: 'bbp2' }, deviceType: 'ble', gatewayRouted: true }, '网关子设备'],
  ] as const)('rejects unsupported entry %j with its actual reason', (device, reason) => {
    const state = taskEntryState(device);
    expect(state.available).toBe(false); expect(state.description).toContain(reason);
    expect(state.description).not.toContain('0 条');
  });
  it('allows querying an owned WiFi entry without asserting task support, time readiness or four slots', () => {
    const state = taskEntryState({ config: { mode: 'bbp2' } });
    expect(state.available).toBe(true); expect(state.description).toContain('查询结果');
    expect(state.description).not.toContain('已支持'); expect(state.description).not.toContain('授时');
    expect(state.description).not.toContain('4');
  });
  it('distinguishes service and catalog/table unavailability from an empty or stopped device task table', () => {
    expect(taskErrorText(new Error('TASK_UNAVAILABLE'))).toContain('不代表设备离线');
    expect(taskErrorText(new Error('TASK_UNAVAILABLE'))).toContain('任务已停止');
    for (const code of ['TASK_CATALOG_UNAVAILABLE', 'TASK_CATALOG_INVALID'])
      expect(taskErrorText(new Error(code))).toContain('容量和可用属性尚未确认');
    expect(taskErrorText(new Error('TASK_TABLE_UNAVAILABLE'))).toContain('不能据此判断任务为空或已停止');
    expect(taskErrorText(new Error('TASK_TABLE_CHANGED'))).toContain('手动刷新');
  });
});

describe('manifest task directory candidates', () => {
  const manifest = (fields: DeviceV2Manifest['fields']): DeviceV2Manifest => ({ revision: 1, fingerprint: 'f'.repeat(64), fields });
  const field = (key: string, type = 0, access = 3, kind = 0) => ({ id: 1, key, type, access, kind });
  it('offers only bounded full-order and single writable scalar candidates without using the manifest hash', () => {
    const input = manifest([field('power'), field('level', 1), field('temperature', 3, 1), field('name', 5), field('action', 0, 3, 1)]);
    const candidates = taskDirectoryCandidates(input);
    expect(candidates).toEqual([
      [{ key: 'power', valueType: 'boolean' }, { key: 'level', valueType: 'int' }],
      [{ key: 'power', valueType: 'boolean' }], [{ key: 'level', valueType: 'int' }],
    ]);
    expect(Object.isFrozen(candidates)).toBe(true);
    expect(Object.isFrozen(candidates[0])).toBe(true);
    input.fields[0].key = 'changed';
    expect(candidates[0][0].key).toBe('power');
  });
  it('does not invent subsets, ordering, permissions, or a cache for absent or malformed sources', () => {
    expect(taskDirectoryCandidates()).toEqual([]);
    expect(taskDirectoryCandidates(manifest([field('power')]))).toEqual([[{ key: 'power', valueType: 'boolean' }]]);
    for (const fields of [[field('same'), field('same')], [field('bad\0key')], [field('\ud800')], [field('x'.repeat(65))]])
      expect(taskDirectoryCandidates(manifest(fields))).toEqual([]);
    const many = Array.from({ length: 64 }, (_, i) => field('key' + i));
    expect(taskDirectoryCandidates(manifest(many))).toHaveLength(64);
    expect(taskDirectoryCandidates(manifest([...many, field('overflow')]))).toEqual([]);
    expect(taskDirectoryCandidates(manifest(Array.from({ length: 257 }, () => field('x'))))).toEqual([]);
    expect(taskDirectoryCandidates(manifest([field('string-number', '0' as unknown as number)]))).toEqual([]);
  });
});
