export type LicenseMode = 'perpetual' | 'subscription' | 'trial';
export type OrderIntent = 'new' | 'renew_updates' | 'add_seats';
export type ReleaseChannel = 'stable' | 'beta' | 'canary';

export interface LicensePayload {
  v: 1;
  iss: 'nomadkey';
  kid: string;
  app_id: string;
  lic_id: string;
  license_mode: LicenseMode;
  tier: string;
  device_hash: string;
  iat: number;
  exp: number | null;
  updates_until: number | null;
}

export interface VerifyOfflineContext {
  appId: string;
  deviceHash: string;
  appBuildTs: number;
  nowTs: number;
  gracePeriodSecs?: number;
  refreshHintSecs?: number;
}

export type VerifyOfflineResult =
  | {
      status: 'Active';
      tier: string;
      licenseMode: LicenseMode;
      needsRefresh: boolean;
      payload: LicensePayload;
    }
  | {
      status: 'GracePeriod';
      tier: string;
      licenseMode: LicenseMode;
      needsRefresh: true;
      payload: LicensePayload;
    }
  | {
      status: 'UpdateExpired';
      tier: string;
      updatesUntil: number;
      needsRefresh: false;
      payload: LicensePayload;
    }
  | {
      status: 'Invalid';
      reason: string;
    };

export interface ReleaseArtifact {
  urls: string[];
  sha256: string;
  size_bytes: number;
  installer_type?: string;
  artifact_kid?: string;
  artifact_sig?: string;
  tauri_signature?: string;
}

export interface ReleaseNode {
  version: string;
  version_code: number;
  build_ts: number;
  is_bridge_release: boolean;
  mandatory: boolean;
  release_notes: string;
  published_at: number;
  artifact: ReleaseArtifact;
}

export interface LatestReleaseNotice {
  version: string;
  version_code: number;
  build_ts: number;
  release_notes: string;
  requires_update_renewal: boolean;
  renewal_url: string | null;
}

export interface UpdateManifestPayload {
  v: 1;
  iss: 'nomadkey';
  type: 'update_manifest';
  kid: string;
  app_id: string;
  channel: ReleaseChannel;
  platform: string;
  iat: number;
  exp: number;
  force_min_version: string | null;
  eligible_release: ReleaseNode | null;
  latest_release: LatestReleaseNotice | null;
}

export interface VerifyUpdateManifestContext {
  appId: string;
  platform: string;
  nowTs?: number;
  currentVersionCode?: number;
  localUpdatesUntil?: number | null;
  releaseKeyRing?: Record<string, string>;
  requireColdArtifactSig?: boolean;
}

export type VerifyUpdateManifestResult =
  | { ok: true; manifest: UpdateManifestPayload }
  | { ok: false; reason: string };

export interface NomadKeyClientOptions {
  baseUrl: string;
  appId: string;
  keyRing: Record<string, string>;
  releaseKeyRing?: Record<string, string>;
  fetchImpl?: typeof globalThis.fetch;
  timeoutMs?: number;
}

export interface DeviceIdentityParams {
  machineId?: string;
  deviceHash?: string;
}

export interface ActivateParams extends DeviceIdentityParams {
  licenseKey: string;
  deviceName?: string;
  platform?: string;
  appVersion?: string;
  appBuildTs?: number;
}

export interface ActivateResponse {
  ok: true;
  token: string;
  license_mode: LicenseMode;
  tier: string;
  is_permanent_offline: boolean;
  exp: number | null;
  updates_until: number | null;
  server_ts: number;
  device_hash: string;
  verified: VerifyOfflineResult;
}

export interface RefreshResponse {
  ok: true;
  token: string;
  license_mode: LicenseMode;
  tier: string;
  is_permanent_offline: boolean;
  exp: number | null;
  updates_until: number | null;
  server_ts: number;
}

export interface DeactivateResponse {
  ok: true;
  remaining_devices: number;
}

export interface CheckUpdateParams extends DeviceIdentityParams {
  currentVersion: string;
  currentVersionCode?: number;
  currentBuildTs?: number;
  platform: string;
  channel?: ReleaseChannel;
  token?: string;
  nowTs?: number;
  localUpdatesUntil?: number | null;
  releaseKeyRing?: Record<string, string>;
  requireColdArtifactSig?: boolean;
}

export interface UpdateCheckResponse {
  ok: true;
  signed_manifest: string;
  manifest: UpdateManifestPayload;
  force_update_required?: boolean;
  verifiedManifest: VerifyUpdateManifestResult;
}

export class NomadKeyClientError extends Error {
  readonly code: string;
  readonly status: number;
  readonly isRevoked: boolean;
  constructor(code: string, message: string, status: number);
}

export function computeDeviceHash(platformMachineId: string, appId: string): Promise<string>;

export function verifyOfflineToken(
  token: string,
  ctx: VerifyOfflineContext,
  keyRing: Record<string, string>
): Promise<VerifyOfflineResult>;

export function verifyUpdateManifest(
  signedManifest: string,
  ctx: VerifyUpdateManifestContext,
  keyRing: Record<string, string>
): Promise<VerifyUpdateManifestResult>;

export function createNomadKeyClient(options: NomadKeyClientOptions): {
  computeDeviceHash(machineId: string): Promise<string>;
  buildCheckoutUrl(params?: {
    planId?: string;
    email?: string;
    channelId?: string;
    intent?: OrderIntent;
    licenseKey?: string;
    embed?: boolean;
  }): string;
  activate(params: ActivateParams): Promise<ActivateResponse>;
  verifyLocal(
    params: DeviceIdentityParams & {
      token: string;
      appBuildTs: number;
      nowTs?: number;
      gracePeriodSecs?: number;
      refreshHintSecs?: number;
    }
  ): Promise<VerifyOfflineResult>;
  refresh(
    params: DeviceIdentityParams & { token: string; appBuildTs?: number }
  ): Promise<RefreshResponse>;
  deactivate(params: DeviceIdentityParams & { token: string }): Promise<DeactivateResponse>;
  verifyUpdateManifest(
    signedManifest: string,
    params: Omit<VerifyUpdateManifestContext, 'appId'>
  ): Promise<VerifyUpdateManifestResult>;
  checkUpdate(params: CheckUpdateParams): Promise<UpdateCheckResponse>;
};
