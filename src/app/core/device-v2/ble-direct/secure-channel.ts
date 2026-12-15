import {
  Bbp2Frame,
  Bbp2FrameFlag,
  Bbp2MessageKind,
  decodeFrame,
  encodeFrame,
} from '../../protocol/device-v2';
import { DirectSecureInitiator } from './crypto';
import { BleDirectRecordLink } from './transport';
import { DirectDeviceFrameChannel } from '../../protocol/device-v2/direct-session';
import type { AdminTaskChannelPort, AdminTaskPrivateSender } from './admin-task-private-holder';

export class BleDirectSecureChannel implements DirectDeviceFrameChannel {
  private closed = false;
  private sendTail: Promise<void> = Promise.resolve();
  private sends = 0;
  private terminalFailure?: { error: unknown };
  private closePromise?: Promise<void>;

  constructor(
    readonly logicalDeviceId: string,
    private readonly link: BleDirectRecordLink,
    private readonly secure: DirectSecureInitiator,
    private readonly maxFrameSize: number,
    private sequence: number,
    private readonly taskPort?: AdminTaskChannelPort,
  ) {
    taskPort?.bindSender((body, permit) => this.sendFrame(this.createFrame(Bbp2MessageKind.TaskManagement, 0, body.slice()), permit));
  }

  createFrame(kind: Bbp2MessageKind, flags: number, body: Uint8Array): Bbp2Frame {
    this.sequence = this.sequence === 0xffff ? 1 : this.sequence + 1;
    return { kind, flags, sequence: this.sequence, body };
  }

  send(frame: Bbp2Frame): Promise<void> {
    if (frame.kind === Bbp2MessageKind.NetworkMaintenance) return Promise.reject(Error('NETWORK_MAINTENANCE_PRIVATE_REQUIRED'));
    return this.sendFrame(frame);
  }

  sendNetworkMaintenance(frame: Bbp2Frame, window: {check(): void}): Promise<void> {
    if (frame.kind !== Bbp2MessageKind.NetworkMaintenance || frame.flags !== Bbp2FrameFlag.AckRequired
      || frame.body.length > 60 || !frame.sequence) return Promise.reject(Error('NETWORK_MAINTENANCE_INVALID'));
    window.check(); return this.sendFrame(frame, undefined, () => window.check());
  }

  private sendFrame(frame: Bbp2Frame, taskPermit?: Parameters<AdminTaskPrivateSender>[1], maintenanceCheck?: () => void): Promise<void> {
    this.assertOpen();
    if (this.sends >= 2) return Promise.reject(new Error('BLE_DIRECT_TX_CAPACITY'));
    this.sends++;
    const pending = this.sendTail.then(async () => {
      this.assertOpen();
      try {
        maintenanceCheck?.();
        if (frame.kind === Bbp2MessageKind.TaskManagement) {
          if (!this.taskPort || !taskPermit || frame.flags !== 0 || frame.sequence === 0) throw Error('ADMIN_TASK_PRIVATE_REQUIRED');
          taskPermit(frame.sequence, false, frame.body);
        } else if (taskPermit || frame.kind === Bbp2MessageKind.AdminBleTaskDeviceProof) throw Error('ADMIN_TASK_PRIVATE_REQUIRED');
        const encoded = encodeFrame(frame);
        if (encoded.length > this.maxFrameSize) throw new Error('BLE_DIRECT_FRAME_TOO_LARGE');
        const record = await this.secure.encrypt(encoded);
        this.assertOpen();
        maintenanceCheck?.();
        taskPermit?.(frame.sequence, true, frame.body);
        await this.link.sendRecord(record);
      } catch (error) {
        return this.fail(error);
      }
    }).finally(() => { this.sends--; });
    this.sendTail = pending.catch(() => undefined);
    return pending;
  }

  async receive(): Promise<Bbp2Frame> {
    this.assertOpen();
    try {
      for (;;) {
        const encoded = await this.secure.decrypt(await this.link.receiveRecord(0));
        this.assertOpen();
        if (encoded.length > this.maxFrameSize) throw new Error('BLE_DIRECT_FRAME_TOO_LARGE');
        const frame = decodeFrame(encoded);
        if (frame.kind === Bbp2MessageKind.TaskManagement || frame.kind === Bbp2MessageKind.AdminBleTaskDeviceProof) {
          if (!this.taskPort || frame.flags !== Bbp2FrameFlag.IsResponse || frame.sequence === 0
            || encoded[5] !== 10 || encoded.length > 212) throw Error('ADMIN_TASK_FRAME_INVALID');
          if (frame.kind === Bbp2MessageKind.TaskManagement) this.taskPort.observeResult(frame.body, frame.sequence);
          else {
            if (frame.body.length !== 138) throw Error('ADMIN_TASK_FRAME_INVALID');
            this.taskPort.observeDeviceProof(frame.body, frame.sequence);
          }
          continue;
        }
        return frame;
      }
    } catch (error) {
      return this.fail(error);
    }
  }

  close(): Promise<void> {
    if (!this.closePromise) {
      this.closed = true;
      this.taskPort?.close();
      this.secure.clear();
      // Native cancellation must not wait behind a stalled send. Any crypto
      // operation finishing later rechecks closed before writing its record.
      try { this.closePromise = Promise.resolve(this.link.disconnect()); }
      catch (error) { this.closePromise = Promise.reject(error); }
      void this.closePromise.catch(() => undefined);
    }
    return this.closePromise;
  }

  private assertOpen(): void {
    if (this.terminalFailure) throw this.terminalFailure.error;
    if (this.closed) throw new Error('BLE_DIRECT_SESSION_CLOSED');
  }

  private async fail(error: unknown): Promise<never> {
    // Disconnect also rejects an in-flight receive. Preserve the first cause
    // before cleanup so its DISCONNECTED cannot mask a send/crypto failure.
    this.terminalFailure ??= { error };
    // The failed operation retains its original cause, but close() must still
    // expose native cleanup failure instead of manufacturing a released link.
    await this.close().catch(() => undefined);
    throw this.terminalFailure.error;
  }
}
