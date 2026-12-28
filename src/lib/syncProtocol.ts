import { decryptText, sha256Hex } from './crypto';
import type { AppModule } from '../types';

export const MAX_CHUNK_UTF8_BYTES = 220_000;
export const MAX_CHUNKS_PER_ENTRY = 450;
export const WORKSPACE_V2_CHUNK_KEY = 'workspace-v2';
export const WORKSPACE_MANIFEST_CHUNK_KEY = 'ws_manifest_v1';
export const WORKSPACE_REV_CHUNK_PREFIX = 'ws_rev_';
export const ADAPTIVE_V1_CHUNK_KEY = 'adaptive-v1';

export interface WorkspaceSyncManifest {
  v: 1;
  revId: string;
  baseRevId?: string | null;
  chunkKey: string;
  checksum: string;
  totalChunks: number;
  byteLength: number;
  updatedAt: string;
  deviceId: string;
}

export class SyncConflictError extends Error {
  readonly expectedBaseRevId: string | null;
  readonly remoteRevId: string | null;

  constructor(expectedBaseRevId: string | null, remoteRevId: string | null) {
    super(
      `Cloud sync conflict: another device published revision ${remoteRevId || 'unknown'} (expected ${expectedBaseRevId || 'none'}).`
    );
    this.name = 'SyncConflictError';
    this.expectedBaseRevId = expectedBaseRevId;
    this.remoteRevId = remoteRevId;
  }
}

/**
 * Pure compare-and-swap guard evaluated inside a Firestore transaction before publishing a manifest pointer.
 * Rejects publishing if another device has committed a newer revision since this device last synced.
 */
export function decideManifestPublish(params: {
  remoteManifest: Pick<WorkspaceSyncManifest, 'revId' | 'deviceId'> | null;
  expectedBaseRevId: string | null;
  localDeviceId: string;
}): { allowed: true } | { allowed: false; reason: 'remote-advanced'; remoteRevId: string | null } {
  const { remoteManifest, expectedBaseRevId, localDeviceId } = params;
  if (!remoteManifest || !remoteManifest.revId) {
    return { allowed: true };
  }
  if (expectedBaseRevId === remoteManifest.revId) {
    return { allowed: true };
  }
  // If we have no recorded baseRevId (e.g. fresh session before initial snapshot finished), never blindly clobber another device's manifest!
  if (remoteManifest.deviceId !== localDeviceId || expectedBaseRevId !== null) {
    return {
      allowed: false,
      reason: 'remote-advanced',
      remoteRevId: remoteManifest.revId,
    };
  }
  return { allowed: true };
}

export interface SyncChunkItem {
  ciphertext: string;
  iv: string;
  totalChunks: number;
  checksum: string;
  deviceId: string;
}

export interface SyncChunkGroup {
  app: AppModule;
  chunkKey: string;
  docIds: Set<string>;
  chunks: Map<number, SyncChunkItem>;
}

export function splitTextByUtf8Bytes(text: string, maxBytes = MAX_CHUNK_UTF8_BYTES): string[] {
  if (!text) return [''];
  const encoder = new TextEncoder();
  if (encoder.encode(text).length <= maxBytes) {
    return [text];
  }
  const chunks: string[] = [];
  let start = 0;
  const len = text.length;

  while (start < len) {
    let end = Math.min(len, start + maxBytes);
    if (end < len && text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff) {
      end--;
    }
    let slice = text.slice(start, end);
    let byteLen = encoder.encode(slice).length;

    while (byteLen > maxBytes && end > start + 1) {
      const ratio = maxBytes / byteLen;
      let nextEnd = start + Math.max(1, Math.floor((end - start) * ratio * 0.95));
      if (nextEnd >= end) nextEnd = end - 1;
      if (
        nextEnd > start + 1 &&
        text.charCodeAt(nextEnd - 1) >= 0xd800 &&
        text.charCodeAt(nextEnd - 1) <= 0xdbff
      ) {
        nextEnd--;
      }
      end = nextEnd;
      slice = text.slice(start, end);
      byteLen = encoder.encode(slice).length;
    }

    chunks.push(slice);
    start = end;
  }

  return chunks;
}

export async function assembleAndVerifyChunkGroup(
  grp: SyncChunkGroup,
  dek: CryptoKey
): Promise<{
  ok: boolean;
  plaintext: string | null;
  headChecksum: string;
  headDeviceId: string;
  decryptFailed: boolean;
}> {
  const head = grp.chunks.get(0);
  if (!head || grp.chunks.size < head.totalChunks) {
    return {
      ok: false,
      plaintext: null,
      headChecksum: head?.checksum || '',
      headDeviceId: head?.deviceId || '',
      decryptFailed: false,
    };
  }

  let assembled = '';
  for (let i = 0; i < head.totalChunks; i++) {
    const c = grp.chunks.get(i);
    if (!c || c.checksum !== head.checksum) {
      return {
        ok: false,
        plaintext: null,
        headChecksum: head.checksum,
        headDeviceId: head.deviceId,
        decryptFailed: false,
      };
    }
    try {
      assembled += await decryptText(c.ciphertext, c.iv, dek);
    } catch {
      return {
        ok: false,
        plaintext: null,
        headChecksum: head.checksum,
        headDeviceId: head.deviceId,
        decryptFailed: true,
      };
    }
  }

  const computedHash = await sha256Hex(assembled);
  if (computedHash !== head.checksum) {
    return {
      ok: false,
      plaintext: null,
      headChecksum: head.checksum,
      headDeviceId: head.deviceId,
      decryptFailed: false,
    };
  }

  return {
    ok: true,
    plaintext: assembled,
    headChecksum: head.checksum,
    headDeviceId: head.deviceId,
    decryptFailed: false,
  };
}

/**
 * Pure deterministic resolver for encrypted sync doc groups.
 * Enforces atomic manifest pointer priority (`ws_manifest_v1` -> `ws_rev_*`),
 * rejects partial/corrupted unreferenced revisions without disrupting active state,
 * and remains 100% compatible with legacy `workspace-v2`, `revision`, and `planner` docs.
 */
export async function resolveSyncedDocsFromGroups(params: {
  groups: Map<string, SyncChunkGroup>;
  dek: CryptoKey;
  localDeviceId: string;
  prevChecksums?: Map<string, string>;
}): Promise<{
  revision: Record<string, string>;
  planner: Record<string, string>;
  workspaceV2Json: string | null;
  adaptiveV1Json: string | null;
  committedRevId: string | null;
  fromRemoteDevice: boolean;
  workspaceFromRemoteDevice: boolean;
  adaptiveFromRemoteDevice: boolean;
  nextChecksums: Map<string, string>;
  decryptFailed: boolean;
}> {
  const { groups, dek, localDeviceId, prevChecksums = new Map<string, string>() } = params;
  const revision: Record<string, string> = {};
  const planner: Record<string, string> = {};
  const nextChecksums = new Map<string, string>(prevChecksums);

  let workspaceV2Json: string | null = null;
  let adaptiveV1Json: string | null = null;
  let committedRevId: string | null = null;
  let workspaceFromRemoteDevice = false;
  let adaptiveFromRemoteDevice = false;
  let anyOtherFromRemote = false;

  const manifestGrp = groups.get(`revision::${WORKSPACE_MANIFEST_CHUNK_KEY}`);
  let manifestResolved = false;
  if (manifestGrp) {
    const mRes = await assembleAndVerifyChunkGroup(manifestGrp, dek);
    if (mRes.decryptFailed) {
      return {
        revision,
        planner,
        workspaceV2Json: null,
        adaptiveV1Json: null,
        committedRevId: null,
        fromRemoteDevice: false,
        workspaceFromRemoteDevice: false,
        adaptiveFromRemoteDevice: false,
        nextChecksums,
        decryptFailed: true,
      };
    }
    if (mRes.ok && mRes.plaintext) {
      try {
        const manifest = JSON.parse(mRes.plaintext) as WorkspaceSyncManifest;
        if (manifest && manifest.v === 1 && manifest.chunkKey && manifest.checksum) {
          const revGrp = groups.get(`revision::${manifest.chunkKey}`);
          if (revGrp) {
            const rRes = await assembleAndVerifyChunkGroup(revGrp, dek);
            if (rRes.decryptFailed) {
              return {
                revision,
                planner,
                workspaceV2Json: null,
                adaptiveV1Json: null,
                committedRevId: null,
                fromRemoteDevice: false,
                workspaceFromRemoteDevice: false,
                adaptiveFromRemoteDevice: false,
                nextChecksums,
                decryptFailed: true,
              };
            }
            if (rRes.ok && rRes.plaintext !== null && rRes.headChecksum === manifest.checksum) {
              workspaceV2Json = rRes.plaintext;
              committedRevId = manifest.revId;
              manifestResolved = true;
              const gkManifest = `revision::${WORKSPACE_MANIFEST_CHUNK_KEY}`;
              const prevChecksum = prevChecksums.get(gkManifest);
              if (prevChecksum !== mRes.headChecksum && manifest.deviceId !== localDeviceId) {
                workspaceFromRemoteDevice = true;
              }
              nextChecksums.set(gkManifest, mRes.headChecksum);
              nextChecksums.set(`revision::${manifest.chunkKey}`, rRes.headChecksum);
            }
          }
        }
      } catch {
        // Malformed manifest falls through safely to legacy fallback if available
      }
    }
  }

  for (const [gk, grp] of groups.entries()) {
    if (
      grp.app === 'revision' &&
      (grp.chunkKey === WORKSPACE_MANIFEST_CHUNK_KEY ||
        grp.chunkKey.startsWith(WORKSPACE_REV_CHUNK_PREFIX))
    ) {
      continue;
    }

    if (grp.app === 'revision' && grp.chunkKey === WORKSPACE_V2_CHUNK_KEY && manifestResolved) {
      continue;
    }

    const res = await assembleAndVerifyChunkGroup(grp, dek);
    if (res.decryptFailed) {
      return {
        revision,
        planner,
        workspaceV2Json: null,
        adaptiveV1Json: null,
        committedRevId: null,
        fromRemoteDevice: false,
        workspaceFromRemoteDevice: false,
        adaptiveFromRemoteDevice: false,
        nextChecksums,
        decryptFailed: true,
      };
    }
    if (!res.ok || res.plaintext === null) continue;

    const prevChecksum = prevChecksums.get(gk);
    const isChangedRemote = prevChecksum !== res.headChecksum && res.headDeviceId !== localDeviceId;
    nextChecksums.set(gk, res.headChecksum);

    if (grp.app === 'revision' && grp.chunkKey === WORKSPACE_V2_CHUNK_KEY) {
      workspaceV2Json = res.plaintext;
      if (isChangedRemote) workspaceFromRemoteDevice = true;
    } else if (grp.app === 'revision' && grp.chunkKey === ADAPTIVE_V1_CHUNK_KEY) {
      adaptiveV1Json = res.plaintext;
      if (isChangedRemote) adaptiveFromRemoteDevice = true;
    } else if (grp.app === 'revision') {
      revision[grp.chunkKey] = res.plaintext;
      if (isChangedRemote) anyOtherFromRemote = true;
    } else {
      planner[grp.chunkKey] = res.plaintext;
      if (isChangedRemote) anyOtherFromRemote = true;
    }
  }

  return {
    revision,
    planner,
    workspaceV2Json,
    adaptiveV1Json,
    committedRevId,
    fromRemoteDevice: workspaceFromRemoteDevice || adaptiveFromRemoteDevice || anyOtherFromRemote,
    workspaceFromRemoteDevice,
    adaptiveFromRemoteDevice,
    nextChecksums,
    decryptFailed: false,
  };
}
