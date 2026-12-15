import { API, isGatewayUrl } from './api.config';

describe('Gateway maps exact authenticated routes', () => {
  it.each(['/config', '/tiles/base/1/0/1', '/tiles/annotation/18/262143/262143'])(
    'admits the fixed origin and valid route %s', suffix => {
      expect(isGatewayUrl(`${API.BASE_URL}/api/v2/maps${suffix}`)).toBe(true);
    });
  it.each(['/config/', '/config?token=x', '/config#x', '/tiles/base/0/0/0',
    '/tiles/base/19/0/0', '/tiles/base/1/2/0', '/tiles/base/1/0/2', '/tiles/base/01/0/0',
    '/tiles/base/1/-1/0', '/tiles/base/1/0.5/0', '/tiles/base/1/00/0', '/tiles/other/1/0/0',
    '/tiles/base/1/0/0/', '/tiles/base/1/0/0?x=1', '/tiles/base/1/0/0#x',
    '/tiles/base/1/%30/0', '/tiles/base/1/0/0\n', '/tiles/base/1/0/../0'])(
    'rejects malformed or extended route %s', suffix => {
      expect(isGatewayUrl(`${API.BASE_URL}/api/v2/maps${suffix}`)).toBe(false);
    });
  it('does not widen the origin or other maps routes', () => {
    for (const url of ['https://foreign.invalid/api/v2/maps/config',
      API.BASE_URL + '.invalid/api/v2/maps/config', API.BASE_URL + '/api/v2/maps/key']) {
      expect(isGatewayUrl(url)).toBe(false);
    }
    expect(isGatewayUrl(API.AUTH.ME)).toBe(true);
    expect(isGatewayUrl(API.DEVICE_V2.LIST)).toBe(true);
  });
});
