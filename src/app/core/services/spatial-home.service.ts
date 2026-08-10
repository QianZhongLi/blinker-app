import { Injectable } from '@angular/core';

export interface SpatialRoom {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
}

export interface SpatialHome {
  id: string;
  name: string;
  rooms: SpatialRoom[];
  createdAt: number;
  updatedAt: number;
}

export interface SpatialSelection {
  homeId: string;
  roomId: string;
}

export interface SpatialDeviceAssignment extends SpatialSelection {
  updatedAt: number;
}

interface SpatialRegistry {
  v: 1;
  active: SpatialSelection;
  homes: SpatialHome[];
  assignments: { [deviceId: string]: SpatialDeviceAssignment };
  updatedAt: number;
}

export interface SpatialStorageIds {
  plan: string;
  glb: string;
  devices: string;
}

const REGISTRY_KEY = 'blinker.spatial.registry.v1';
const DEFAULT_HOME_ID = 'home-main';
const DEFAULT_ROOM_ID = 'room-main';

@Injectable({ providedIn: 'root' })
export class SpatialHomeService {
  private registry: SpatialRegistry = this.load();

  get homes(): SpatialHome[] {
    return this.registry.homes;
  }

  get active(): SpatialSelection {
    return { ...this.registry.active };
  }

  get activeHome(): SpatialHome {
    return this.findHome(this.registry.active.homeId) || this.registry.homes[0];
  }

  get activeRoom(): SpatialRoom {
    const home = this.activeHome;
    return home.rooms.find(room => room.id === this.registry.active.roomId) || home.rooms[0];
  }

  select(homeId: string, roomId: string): SpatialSelection {
    const home = this.findHome(homeId) || this.registry.homes[0];
    const room = home.rooms.find(item => item.id === roomId) || home.rooms[0];
    this.registry.active = { homeId: home.id, roomId: room.id };
    this.persist();
    return this.active;
  }

  createHome(): SpatialSelection {
    const now = Date.now();
    const index = this.registry.homes.length + 1;
    const homeId = this.uniqueId('home');
    const roomId = this.uniqueId('room');
    this.registry.homes.push({
      id: homeId,
      name: `住宅 ${index}`,
      rooms: [{ id: roomId, name: '全屋', createdAt: now, updatedAt: now }],
      createdAt: now,
      updatedAt: now
    });
    return this.select(homeId, roomId);
  }

  createRoom(homeId: string): SpatialSelection {
    const home = this.findHome(homeId) || this.activeHome;
    const now = Date.now();
    const room: SpatialRoom = {
      id: this.uniqueId('room'),
      name: `房间 ${home.rooms.length + 1}`,
      createdAt: now,
      updatedAt: now
    };
    home.rooms.push(room);
    home.updatedAt = now;
    return this.select(home.id, room.id);
  }

  renameHome(homeId: string, name: string) {
    const home = this.findHome(homeId);
    const next = String(name || '').trim();
    if (!home || !next) return;
    home.name = next.slice(0, 24);
    home.updatedAt = Date.now();
    this.persist();
  }

  renameRoom(homeId: string, roomId: string, name: string) {
    const home = this.findHome(homeId);
    const room = home?.rooms.find(item => item.id === roomId);
    const next = String(name || '').trim();
    if (!room || !next) return;
    room.name = next.slice(0, 24);
    room.updatedAt = Date.now();
    home.updatedAt = room.updatedAt;
    this.persist();
  }

  getAssignment(deviceId: string): SpatialDeviceAssignment | null {
    const assignment = this.registry.assignments[String(deviceId || '')];
    return assignment ? { ...assignment } : null;
  }

  assignDevice(deviceId: string, selection: SpatialSelection = this.registry.active) {
    const id = String(deviceId || '');
    if (!id) return;
    const selected = this.select(selection.homeId, selection.roomId);
    this.registry.assignments[id] = { ...selected, updatedAt: Date.now() };
    this.persist();
  }

  clearDevice(deviceId: string, onlyIf?: SpatialSelection) {
    const id = String(deviceId || '');
    const current = this.registry.assignments[id];
    if (!current) return;
    if (onlyIf && (current.homeId !== onlyIf.homeId || current.roomId !== onlyIf.roomId)) return;
    delete this.registry.assignments[id];
    this.persist();
  }

  getStorageIds(selection: SpatialSelection = this.registry.active): SpatialStorageIds {
    if (selection.homeId === DEFAULT_HOME_ID && selection.roomId === DEFAULT_ROOM_ID) {
      return { plan: 'home-main', glb: 'home-main-glb', devices: 'home-main-devices' };
    }
    const suffix = `${this.safeId(selection.homeId)}-${this.safeId(selection.roomId)}`;
    return {
      plan: `spatial-${suffix}`,
      glb: `spatial-${suffix}-glb`,
      devices: `spatial-${suffix}-devices`
    };
  }

  roomLabel(selection: SpatialSelection): string {
    const home = this.findHome(selection.homeId);
    const room = home?.rooms.find(item => item.id === selection.roomId);
    return home && room ? `${home.name} / ${room.name}` : '';
  }

  private load(): SpatialRegistry {
    const fallback = this.createDefaultRegistry();
    try {
      const parsed = JSON.parse(localStorage.getItem(REGISTRY_KEY) || 'null') as SpatialRegistry;
      if (parsed?.v !== 1 || !Array.isArray(parsed.homes) || !parsed.homes.length) return fallback;
      const homes = parsed.homes
        .filter(home => home && typeof home.id === 'string' && Array.isArray(home.rooms) && home.rooms.length)
        .map(home => ({
          ...home,
          rooms: home.rooms.filter(room => room && typeof room.id === 'string')
        }))
        .filter(home => home.rooms.length);
      if (!homes.length) return fallback;
      const registry: SpatialRegistry = {
        v: 1,
        active: parsed.active || { homeId: homes[0].id, roomId: homes[0].rooms[0].id },
        homes,
        assignments: parsed.assignments && typeof parsed.assignments === 'object' ? parsed.assignments : {},
        updatedAt: Number(parsed.updatedAt) || Date.now()
      };
      const home = homes.find(item => item.id === registry.active.homeId) || homes[0];
      const room = home.rooms.find(item => item.id === registry.active.roomId) || home.rooms[0];
      registry.active = { homeId: home.id, roomId: room.id };
      return registry;
    } catch (_error) {
      return fallback;
    }
  }

  private createDefaultRegistry(): SpatialRegistry {
    const now = Date.now();
    return {
      v: 1,
      active: { homeId: DEFAULT_HOME_ID, roomId: DEFAULT_ROOM_ID },
      homes: [{
        id: DEFAULT_HOME_ID,
        name: '我的住宅',
        rooms: [{ id: DEFAULT_ROOM_ID, name: '全屋', createdAt: now, updatedAt: now }],
        createdAt: now,
        updatedAt: now
      }],
      assignments: {},
      updatedAt: now
    };
  }

  private findHome(homeId: string): SpatialHome | null {
    return this.registry.homes.find(home => home.id === homeId) || null;
  }

  private uniqueId(prefix: string): string {
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  }

  private safeId(value: string): string {
    return String(value || '').replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 60) || 'main';
  }

  private persist() {
    this.registry.updatedAt = Date.now();
    try {
      localStorage.setItem(REGISTRY_KEY, JSON.stringify(this.registry));
    } catch (_error) { }
  }
}
